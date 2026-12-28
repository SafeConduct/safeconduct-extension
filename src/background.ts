// The background worker: the only part that holds the API key and calls the
// SafeConduct API. Content scripts ask it for tokens; they get the token and the
// task's public details, never the key. It also takes the key from the dashboard's
// connect page, keeps each tab's latest captcha for the popup, and paints the
// toolbar button.
//
// In the browser profile (chrome.storage.local, closed to content scripts):
//   enabled     the switch's position, once it was used
//   choices     the policy and captcha types chosen in the popup's Settings (only what differs from the defaults)
//   connection  the connected key, its name and id
//   pending     a connect that was started: its state and tab
//   gone        the connected key was refused and forgotten
//   lastKeyId   after Disconnect: the id (not the secret) of the key this browser had,
//               named to the connect page so the site can offer that key again
//   history     the last solves
//   spent       what the key in use spent today (UTC)
//   providers   the solvers' names from the API's public list, kept for a day
//   sitekeysOpen  the popup's list of the page's sitekeys is unfolded (the popup writes it)
// For the browser's session only (chrome.storage.session): `tab:<id>`, the latest
// captcha on that tab.

import { ApiError, buildTaskRequest, getBalance, getProviderNames, getTask, solve, triedOf, type Deps } from "./shared/api.ts";
import { applyChoice, effectiveConfig, pageSettings, parseChoices, parseConnection, type Config, type Effective, type KeySource } from "./shared/config.ts";
import { answerExternal, connectUrl, newState, parsePending, suggestedName, type Pending } from "./shared/connect.ts";
import { taskType } from "./shared/detect.ts";
import {
  SOLVE_PORT,
  type BalanceReply,
  type HelloReply,
  type HelloRequest,
  type HistoryEntry,
  type OffMessage,
  type PopupRequest,
  type PopupState,
  type SignalMessage,
  type SettingsMessage,
  type SignalState,
  type SkippedMessage,
  type SolveDetail,
  type SolveReply,
  type SolveRequest,
  type TaskMade,
} from "./shared/messages.ts";
import { freshNames, type Names } from "./shared/providers.ts";
import { hostOf, siteAllowed } from "./shared/sites.ts";
import { awake } from "./shared/awake.ts";
import { addSpend, spentToday } from "./shared/spend.ts";
import type { Late, TabStatus } from "./shared/view.ts";

const HISTORY_SIZE = 20;
/** After a read of the solvers' names that failed, the next one waits this long. */
const NAMES_RETRY_MS = 5 * 60_000;

const deps: Deps = {
  fetch: (url, init) => fetch(url, init),
  // A solve polls every 2 seconds; each wait keeps the worker from being stopped (shared/awake.ts).
  sleep: awake((ms) => new Promise((resolve) => setTimeout(resolve, ms)), () => chrome.runtime.getPlatformInfo()),
  now: () => Date.now(),
};

// The profile holds the API key: only the extension's own pages and this worker
// may read it, not content scripts.
void chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch(() => {});

/** config.json from the extension's folder, with the switch and the connected key from the profile. */
async function loadConfig(): Promise<Effective> {
  let file: unknown = {};
  try {
    file = await (await fetch(chrome.runtime.getURL("config.json"), { cache: "no-store" })).json();
  } catch (err) {
    console.warn("[SafeConduct] config.json could not be read:", err);
  }
  const effective = effectiveConfig(file, await chrome.storage.local.get(["enabled", "connection", "choices"]));
  for (const warning of effective.warnings) console.warn("[SafeConduct]", warning);
  return effective;
}

const allowed = (config: Config, tabUrl: string | undefined, frameUrl: string) =>
  config.enabled && siteAllowed([tabUrl ?? "", frameUrl], config.skipSites, config.onlySites);

/** The API refused the connected key: forget it, so the popup offers to connect again. */
async function forgetDeadKey(apiKey: string): Promise<void> {
  const { connection } = await chrome.storage.local.get("connection");
  if (parseConnection(connection)?.apiKey !== apiKey) return;
  await chrome.storage.local.set({ gone: true });
  // Not a key to ask for again: it is gone, or another browser was given it.
  await chrome.storage.local.remove(["connection", "lastKeyId"]);
}

/** Disconnect: the key's secret is forgotten; its id stays, for connecting again. */
async function disconnect(): Promise<void> {
  const { connection } = await chrome.storage.local.get("connection");
  const keyId = parseConnection(connection)?.keyId;
  if (keyId) await chrome.storage.local.set({ lastKeyId: keyId });
  await chrome.storage.local.remove("connection");
}

// ---- solving ---------------------------------------------------------------------

async function runSolve(request: SolveRequest, tabUrl: string | undefined, signal: AbortSignal, onTask: (taskId: string) => void): Promise<SolveReply> {
  const started = Date.now();
  const { params, pageUrl } = request;
  const detail: SolveDetail = { type: taskType(params), taskId: null, provider: null, cost: null, ms: null, error: null };
  const { config, keySource, keyId } = await loadConfig();
  let token = "";
  let respKey: string | undefined;
  /** The latest task's id, as soon as it exists. */
  let made: string | null = null;
  /** The failed task's end was not seen, and what it tried. */
  let open = false;
  let tried = undefined as ReturnType<typeof triedOf> | undefined;
  try {
    if (!allowed(config, tabUrl, pageUrl)) throw new ApiError("DISABLED", "the extension is switched off for this site");
    const body = buildTaskRequest(params, pageUrl, request.userAgent || navigator.userAgent, config);
    const { task } = await solve(deps, config, body, {
      retries: config.retries,
      signal,
      onTask: (id) => {
        made = id;
        onTask(id);
      },
    });
    token = task.solution!.token;
    respKey = task.solution!.respKey;
    detail.taskId = task.id;
    detail.provider = task.provider ?? null;
    detail.cost = task.cost ?? null;
  } catch (err) {
    // Not the API client's own error: something broke here, after the task was made, perhaps.
    const e = err instanceof ApiError ? err : new ApiError("EXTENSION_ERROR", err instanceof Error ? err.message : String(err), { taskId: made ?? undefined });
    detail.taskId = e.taskId ?? null;
    open = detail.taskId !== null && e.finished !== true;
    tried = e.tried;
    detail.error = { code: e.code, message: e.message };
    if (e.code === "UNAUTHORIZED" && keySource === "connection") await forgetDeadKey(config.apiKey);
  }
  detail.ms = Date.now() - started;
  if (detail.error?.code !== "ABANDONED") {
    await remember(spendKey(keySource, keyId), {
      at: Date.now(),
      type: detail.type,
      site: hostOf(pageUrl),
      provider: detail.provider,
      cost: detail.cost,
      ms: detail.ms,
      status: detail.error ? "failed" : "solved",
      taskId: detail.taskId,
      error: detail.error?.code ?? null,
      ...(detail.error ? { open, ...(tried?.length ? { tried } : {}) } : {}),
    });
  }
  return detail.error ? { ok: false, detail } : { ok: true, token, respKey, detail };
}

/** Whose spending a solve counts as: the connected key's, or the one in config.json. */
const spendKey = (keySource: KeySource, keyId: string | null): string | null =>
  keySource === "connection" ? keyId ?? "connection" : keySource === "config" ? "config" : null;

// One write at a time, so two solves finishing together both land in the list and in
// today's sum. The list keeps the last twenty; the sum is kept beside it (shared/spend.ts).
let historyWrites: Promise<void> = Promise.resolve();
function remember(key: string | null, entry: HistoryEntry, unlessListed = false): Promise<void> {
  historyWrites = historyWrites
    .then(async () => {
      const { history, spent } = await chrome.storage.local.get(["history", "spent"]);
      const list = Array.isArray(history) ? (history as HistoryEntry[]) : [];
      if (unlessListed && entry.taskId !== null && list.some((h) => h.taskId === entry.taskId)) return;
      const sum = key !== null && entry.status === "solved" ? { spent: addSpend(spent, key, entry.cost, entry.at) } : {};
      await chrome.storage.local.set({ history: [entry, ...list].slice(0, HISTORY_SIZE), ...sum });
    })
    .catch((err) => console.warn("[SafeConduct] the solve could not be saved to the list:", err));
  return historyWrites;
}

/**
 * A failed solve the worker never answered: it was stopped while the task ran, and
 * a new one hears of it from the page. The task, if one was made, goes in the list
 * as one whose end was not seen.
 */
async function rememberLost(detail: SolveDetail, page: string): Promise<void> {
  if (detail.taskId === null || detail.error === null || detail.error.code === "ABANDONED") return;
  const { keySource, keyId } = await loadConfig();
  await remember(spendKey(keySource, keyId), {
    at: Date.now(),
    type: detail.type,
    site: hostOf(page),
    provider: null,
    cost: null,
    ms: detail.ms ?? 0,
    status: "failed",
    taskId: detail.taskId,
    error: detail.error.code,
    open: true,
  }, true);
}

/**
 * The popup asks how tasks whose end was not seen ended: one read of each. A task
 * still running gets what it tried so far; one that ended gets `late`, and a solved
 * one counts in today's spending, as it was charged.
 */
async function recheck(taskIds: string[]): Promise<void> {
  const { config, keySource, keyId } = await loadConfig();
  const ids = [...new Set(taskIds.filter((id) => typeof id === "string" && id))].slice(0, 6);
  const read = await Promise.all(ids.map((id) => getTask(deps, config, id).catch(() => null)));
  const key = spendKey(keySource, keyId);
  historyWrites = historyWrites
    .then(async () => {
      const { history, spent } = await chrome.storage.local.get(["history", "spent"]);
      if (!Array.isArray(history)) return;
      let sum = spent;
      let changed = false;
      const list = (history as HistoryEntry[]).map((h) => {
        const task = read[ids.indexOf(h.taskId ?? "")];
        if (!task || h.status !== "failed" || !h.open || h.late) return h;
        const tried = triedOf(task);
        let late: Late | null = null;
        if (task.status === "ready") late = { status: "solved", provider: task.provider ?? null, cost: task.cost ?? null, code: null };
        else if (task.status === "failed") late = { status: "failed", provider: null, cost: null, code: task.error?.code ?? null };
        if (late?.status === "solved" && key !== null) sum = addSpend(sum, key, late.cost, Date.now());
        if (!late && JSON.stringify(tried) === JSON.stringify(h.tried ?? [])) return h;
        changed = true;
        return { ...h, ...(tried.length ? { tried } : {}), ...(late ? { late } : {}) };
      });
      if (changed) await chrome.storage.local.set({ history: list, ...(sum === spent ? {} : { spent: sum }) });
    })
    .catch((err) => console.warn("[SafeConduct] how a task ended could not be saved:", err));
  return historyWrites;
}

chrome.runtime.onConnect.addListener((port) => {
  const tab = port.sender?.tab;
  if (port.name !== SOLVE_PORT || !tab) return;
  const gone = new AbortController();
  port.onDisconnect.addListener(() => {
    // Reading it says the error was seen. A page that went into the back/forward cache,
    // or away, closes its end; Chrome logs an unchecked error otherwise.
    void chrome.runtime.lastError;
    gone.abort();
  });
  port.onMessage.addListener((request: SolveRequest) => {
    if (typeof request?.params?.sitekey !== "string" || typeof request.pageUrl !== "string") return;
    const told = (taskId: string) => {
      if (!gone.signal.aborted) port.postMessage({ t: "task", taskId } satisfies TaskMade);
    };
    void runSolve(request, tab.url, gone.signal, told).then((reply) => {
      if (!gone.signal.aborted) port.postMessage(reply);
    });
  });
});

// ---- each tab's latest captcha, and the toolbar button ------------------------------
// The button shows the mark; a green dot on a tab whose captcha was solved, a red one
// where it failed, nothing once the tab shows another page; a grey mark while the
// switch is off.

/** A tab's latest captcha and the page it was on. */
interface TabRecord extends TabStatus {
  page: string;
}

const TITLE = chrome.runtime.getManifest().name;
const ICON_ON = { 16: "icons/icon-16.png", 32: "icons/icon-32.png" };
const ICON_OFF = { 16: "icons/icon-16-off.png", 32: "icons/icon-32-off.png" };
const BADGE = { solved: "#00bf6f", failed: "#ff2d55" } as const;

const tabKey = (tabId: number) => `tab:${tabId}`;
/** A page's address without its fragment: the same page as far as its captcha goes. */
const pageOf = (url: string | undefined) => (url ?? "").replace(/#.*$/, "");

// One change at a time and in the order they came, so a page's last word is the one kept.
let tabWrites: Promise<void> = Promise.resolve();
function inOrder(change: () => Promise<void>): Promise<void> {
  tabWrites = tabWrites.then(change).catch((err) => console.warn("[SafeConduct] a tab's state could not be kept:", err));
  return tabWrites;
}

async function paint(tabId: number, state: SignalState | null): Promise<void> {
  try {
    const dot = state === "solved" || state === "failed";
    // A badge with no letters is the dot.
    await chrome.action.setBadgeText({ tabId, text: dot ? " " : "" });
    if (dot) await chrome.action.setBadgeBackgroundColor({ tabId, color: BADGE[state] });
  } catch {
    // The tab is gone.
  }
}

const noteStatus = (tabId: number, page: string, state: SignalState, detail: SolveDetail) =>
  inOrder(async () => {
    const record: TabRecord = {
      state,
      type: detail.type,
      taskId: detail.taskId,
      provider: detail.provider,
      cost: detail.cost,
      ms: detail.ms,
      error: detail.error?.code ?? null,
      since: Date.now(),
      page,
    };
    await chrome.storage.session.set({ [tabKey(tabId)]: record });
    await paint(tabId, state);
  });

/**
 * A captcha whose type is switched off: the popup says so. It does not take the place
 * of a captcha the page is solving or solved: that one says more.
 */
const noteSkipped = (tabId: number, page: string, type: TabRecord["type"]) =>
  inOrder(async () => {
    const key = tabKey(tabId);
    const record = (await chrome.storage.session.get(key))[key] as TabRecord | undefined;
    if (record && record.page === page && record.state !== "detected" && record.state !== "skipped") return;
    const skipped: TabRecord = { state: "skipped", type, taskId: null, provider: null, cost: null, ms: null, error: null, since: Date.now(), page };
    await chrome.storage.session.set({ [key]: skipped });
    await paint(tabId, null);
  });

const clearStatus = (tabId: number, unless?: (record: TabRecord) => boolean) =>
  inOrder(async () => {
    const key = tabKey(tabId);
    const record = (await chrome.storage.session.get(key))[key] as TabRecord | undefined;
    if (!record || unless?.(record)) return;
    await chrome.storage.session.remove(key);
    await paint(tabId, null);
  });

async function statusOf(tabId: number, url: string | undefined): Promise<TabStatus | null> {
  const key = tabKey(tabId);
  const record = (await chrome.storage.session.get(key))[key] as TabRecord | undefined;
  if (!record || record.page !== pageOf(url)) return null;
  const { page: _page, ...status } = record;
  return status;
}

// The tab shows another page (also one this extension does not run on, or one that
// came back from the browser's page cache): its captcha is history.
chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url === undefined && change.status !== "loading") return;
  void clearStatus(tabId, (record) => record.page === pageOf(tab.url));
});
chrome.tabs.onRemoved.addListener((tabId) => void clearStatus(tabId));

/** The button as the switch stands. */
async function paintButton(): Promise<void> {
  const { config } = await loadConfig();
  await chrome.action.setIcon({ path: config.enabled ? ICON_ON : ICON_OFF });
  await chrome.action.setTitle({ title: config.enabled ? TITLE : `${TITLE} (off)` });
}

/** The switch went off: every open page stops now, and no tab keeps a dot. */
async function stopEverywhere(): Promise<void> {
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id === undefined) continue;
    chrome.tabs.sendMessage(tab.id, { t: "off" } satisfies OffMessage).catch(() => {});
    void clearStatus(tab.id);
  }
}

/**
 * Settings changed: open pages solve by the new choices from now on, without a
 * reload, and a tab that said "found, not solved" for a type now on forgets it.
 */
async function settingsChanged(): Promise<void> {
  const { config } = await loadConfig();
  const message: SettingsMessage = { t: "settings", settings: pageSettings(config) };
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id === undefined) continue;
    chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    void clearStatus(tab.id, (record) => record.state !== "skipped" || !config.types.includes(record.type));
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["choices"]) void settingsChanged().catch(() => {});
  if (area !== "local" || !changes["enabled"]) return;
  void paintButton().catch(() => {});
  void loadConfig().then(({ config }) => (config.enabled ? undefined : stopEverywhere()));
});

// The button's picture is not kept by the browser: paint it whenever the worker starts.
void paintButton().catch(() => {});

// Version 0.1 kept the settings of its options page in the profile, a key among them.
// Only the switch carries over; the rest is in config.json or comes from connecting.
void chrome.storage.local.get(["settings", "enabled"]).then(async ({ settings, enabled }) => {
  if (settings === undefined) return;
  const old = (settings as { enabled?: unknown } | null)?.enabled;
  if (enabled === undefined && typeof old === "boolean") await chrome.storage.local.set({ enabled: old });
  await chrome.storage.local.remove("settings");
});

// ---- connecting to an account ---------------------------------------------------------

async function pendingConnect(): Promise<Pending | null> {
  const { pending } = await chrome.storage.local.get("pending");
  const valid = parsePending(pending, Date.now());
  if (!valid && pending !== undefined) await chrome.storage.local.remove("pending");
  return valid;
}

async function openConnectTab(pending: Pending, dashboardBase: string): Promise<void> {
  const data = (navigator as Navigator & { userAgentData?: { brands?: Array<{ brand: string }>; platform?: string } }).userAgentData;
  const name = suggestedName(data, navigator.userAgent);
  const { lastKeyId } = await chrome.storage.local.get("lastKeyId");
  const tab = await chrome.tabs.create({ url: connectUrl(dashboardBase, chrome.runtime.id, pending.state, name, typeof lastKeyId === "string" ? lastKeyId : null) });
  await chrome.storage.local.set({ pending: { ...pending, tabId: tab.id } satisfies Pending });
}

/** "Connect your account": a new state, remembered before the page that will use it opens. */
async function startConnect(): Promise<void> {
  const { config } = await loadConfig();
  const pending: Pending = { state: newState((bytes) => crypto.getRandomValues(bytes)), startedAt: Date.now() };
  await chrome.storage.local.set({ pending });
  await chrome.storage.local.remove("gone");
  await openConnectTab(pending, config.dashboardBase);
}

/** "Open the tab again": the tab if it is still on the dashboard, else a new one with the same state. */
async function reopenConnect(): Promise<void> {
  const pending = await pendingConnect();
  if (!pending) return startConnect();
  const { config } = await loadConfig();
  const tab = pending.tabId === undefined ? undefined : await chrome.tabs.get(pending.tabId).catch(() => undefined);
  if (tab?.id !== undefined && (tab.url ?? tab.pendingUrl ?? "").startsWith(`${new URL(config.dashboardBase).origin}/`)) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return;
  }
  await openConnectTab(pending, config.dashboardBase);
}

// The dashboard's connect page talks to the extension from the web: the manifest's
// externally_connectable says which sites may, and only the settings' dashboardBase
// gets an answer. See shared/connect.ts for the two messages.
chrome.runtime.onMessageExternal.addListener((message: unknown, sender, respond) => {
  void (async () => {
    const [{ config }, pending] = await Promise.all([loadConfig(), pendingConnect()]);
    const { reply, connection, closeTab } = answerExternal(message, sender.origin, {
      dashboardBase: config.dashboardBase,
      pending,
      now: Date.now(),
      version: chrome.runtime.getManifest().version,
      ...(sender.url ? { page: sender.url } : {}),
    });
    if (closeTab) {
      // The connect page's "Close this tab": the tab the message came from, and no other.
      // Answered first, while there is a page to answer; a tab that cannot be closed says so.
      const tabId = sender.tab?.id;
      if (tabId === undefined) return respond({ ok: false, error: "BAD_MESSAGE" });
      respond(reply);
      await chrome.tabs.remove(tabId).catch((err) => console.warn("[SafeConduct] the connect page's tab could not be closed:", err instanceof Error ? err.message : err));
      return;
    }
    if (connection) {
      // The page takes { ok: true } as "the key is kept", and only an { ok: false } as "it is
      // not": so the key is stored before the answer, and once it is stored the answer is
      // { ok: true } whatever else goes wrong. If storing fails, the catch below says nothing.
      await chrome.storage.local.set({ connection });
      await chrome.storage.local.remove(["pending", "gone", "lastKeyId"]).catch((err) => console.warn("[SafeConduct] the finished connect could not be cleared:", err));
    }
    // Anyone else gets an empty answer: the message is closed and nothing is said.
    if (reply) respond(reply);
    else respond();
  })().catch((err) => {
    // Never { ok: false } here: nothing was decided. An empty answer leaves the result open.
    console.warn("[SafeConduct] a message from the dashboard could not be answered:", err instanceof Error ? err.message : err);
    respond();
  });
  return true;
});

// ---- messages -----------------------------------------------------------------------

type Message = HelloRequest | SignalMessage | SkippedMessage | PopupRequest;

// The solvers' names (shared/providers.ts): what the profile keeps is answered at
// once; when that is a day old, or was read from another API address, the public
// list is read again in the background, and the popup draws itself again when the
// profile changes.
let namesTried = 0;
let namesRead: Promise<void> | null = null;
function providerNames(stored: unknown, apiBase: string): Names {
  const kept = (stored as { base?: unknown } | null)?.base === apiBase ? stored : undefined;
  const { names, stale } = freshNames(kept, Date.now());
  if (stale && !namesRead && Date.now() - namesTried >= NAMES_RETRY_MS) {
    namesTried = Date.now();
    namesRead = getProviderNames(deps, apiBase)
      .then((read) => chrome.storage.local.set({ providers: { at: Date.now(), base: apiBase, names: read } }))
      .catch((err) => console.warn("[SafeConduct] the solvers' names could not be read:", err instanceof Error ? err.message : err))
      .finally(() => (namesRead = null));
  }
  return names;
}

async function popupState(tabId: number | null): Promise<PopupState> {
  const [{ config, keySource, keyName, keyId, choices, locked }, pending, stored] = await Promise.all([
    loadConfig(),
    pendingConnect(),
    chrome.storage.local.get(["history", "gone", "providers", "spent"]),
  ]);
  const key = spendKey(keySource, keyId);
  const history = Array.isArray(stored["history"]) ? (stored["history"] as HistoryEntry[]) : [];
  const tab = tabId === null ? undefined : await chrome.tabs.get(tabId).catch(() => undefined);
  await tabWrites;
  return {
    enabled: config.enabled,
    keySource,
    keyName,
    keyId,
    gone: stored["gone"] === true,
    pending: pending !== null,
    dashboardBase: config.dashboardBase,
    tab: { host: hostOf(tab?.url ?? ""), status: withHistory(tab?.id === undefined ? null : await statusOf(tab.id, tab.url), history) },
    history,
    // Nothing is asked of the API before there is a key.
    providers: key === null ? {} : providerNames(stored["providers"], config.apiBase),
    spentMicros: key === null ? 0 : spentToday(stored["spent"], key, Date.now()),
    settings: { policy: config.policy, types: [...config.types], locked, changed: Object.keys(choices).length > 0 },
  };
}

/** Settings: a change to the policy or the types. What config.json sets is not Settings' to change. */
async function choose(change: { policy?: unknown; types?: unknown }): Promise<void> {
  const [{ locked }, { choices }] = await Promise.all([loadConfig(), chrome.storage.local.get("choices")]);
  const wanted = parseChoices({ policy: change.policy, types: change.types });
  const next = applyChoice(parseChoices(choices), {
    ...(locked.policy || change.policy === undefined ? {} : { policy: change.policy === null ? null : wanted.policy ?? null }),
    ...(locked.types || !Array.isArray(change.types) ? {} : { types: wanted.types ?? [] }),
  });
  if (Object.keys(next).length) await chrome.storage.local.set({ choices: next });
  else await chrome.storage.local.remove("choices");
}

/** The page's failed solve, with what its line in the list knows: whether its end was seen, what it tried, how it ended. */
function withHistory(status: TabStatus | null, history: HistoryEntry[]): TabStatus | null {
  if (!status || status.state !== "failed" || status.taskId === null) return status;
  const h = history.find((entry) => entry.taskId === status.taskId);
  if (!h) return status;
  return { ...status, ...(h.open === undefined ? {} : { open: h.open }), ...(h.tried ? { tried: h.tried } : {}), ...(h.late ? { late: h.late } : {}) };
}

async function readBalance(): Promise<BalanceReply> {
  const { config, keySource } = await loadConfig();
  try {
    const b = await getBalance(deps, config);
    // The key's own policy, for Settings; an API before 0.3's does not send it.
    return { ok: true, balance: b.balance, currency: b.currency, policy: typeof b.policy === "string" ? b.policy : null };
  } catch (err) {
    const code = err instanceof ApiError ? err.code : "EXTENSION_ERROR";
    if (code === "UNAUTHORIZED" && keySource === "connection") await forgetDeadKey(config.apiKey);
    return { ok: false, code, message: err instanceof Error ? err.message : String(err) };
  }
}

chrome.runtime.onMessage.addListener((msg: Message, sender, respond) => {
  const fromPage = sender.tab !== undefined && sender.frameId !== undefined;
  const fromOwnPage = sender.id === chrome.runtime.id && (sender.url ?? "").startsWith(chrome.runtime.getURL(""));
  const tabId = sender.tab?.id;

  if (msg?.t === "hello" && fromPage) {
    // A new page in the tab (not one the browser loads ahead, out of sight): what the last one's captcha came to is over.
    if (sender.frameId === 0 && tabId !== undefined && (sender.documentLifecycle ?? "active") === "active") void clearStatus(tabId);
    const top = sender.frameId === 0;
    void Promise.all([loadConfig(), top ? chrome.storage.local.get("providers") : Promise.resolve({} as Record<string, unknown>)]).then(([{ config }, stored]) => {
      respond({
        active: allowed(config, sender.tab?.url, String(msg.frameUrl)),
        off: !config.enabled,
        settings: pageSettings(config),
        // The note names the solver: the names already kept, nothing read for it.
        ...(top ? { names: freshNames(stored["providers"], Date.now()).names } : {}),
      } satisfies HelloReply);
    });
    return true;
  }
  if (msg?.t === "skipped" && fromPage) {
    if (tabId !== undefined && typeof msg.type === "string") void noteSkipped(tabId, pageOf(sender.tab?.url), msg.type);
    return false;
  }
  if (msg?.t === "signal" && fromPage) {
    if (tabId === undefined) return false;
    // From a frame, for the top page's signal.
    if (sender.frameId !== 0) chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch(() => {});
    void noteStatus(tabId, pageOf(sender.tab?.url), msg.state, msg.detail);
    if (msg.state === "failed") void rememberLost(msg.detail, sender.tab?.url ?? sender.url ?? "");
    return false;
  }
  if (!fromOwnPage) return false;

  const done = (work: Promise<unknown>) => {
    void work.then(
      () => respond({ ok: true }),
      (err) => respond({ ok: false, message: err instanceof Error ? err.message : String(err) }),
    );
    return true;
  };
  if (msg?.t === "popup:state") {
    void popupState(typeof msg.tabId === "number" ? msg.tabId : null).then(respond);
    return true;
  }
  if (msg?.t === "popup:balance") {
    void readBalance().then(respond);
    return true;
  }
  if (msg?.t === "popup:enable") return done(chrome.storage.local.set({ enabled: msg.enabled === true }));
  if (msg?.t === "popup:connect") return done(startConnect());
  if (msg?.t === "popup:reopen") return done(reopenConnect());
  if (msg?.t === "popup:disconnect") return done(disconnect());
  if (msg?.t === "popup:recheck") return done(recheck(Array.isArray(msg.taskIds) ? msg.taskIds : []));
  if (msg?.t === "popup:choose") return done(choose(msg));
  if (msg?.t === "popup:reset") return done(chrome.storage.local.remove("choices"));
  return false;
});
