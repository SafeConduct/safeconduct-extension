// The popup. Eleven screens (see shared/view.ts): connect, the balance with the key
// and what it spent today, what happened to the captcha on this page, the last
// solves, the switch, and a footer that says what routing is in force and asks
// before it disconnects. The gear (or the footer's routing line) opens Settings: the
// policy and the captcha types, what config.json sets shown locked. It asks the
// background worker for everything and never reads the key itself; when the
// profile changes (a connect finished, a solve ended, the switch moved) it draws
// itself again.
//
// On every screen it also lists the captchas of the page it is about, with their
// sitekeys to copy (the sitekey finder, shared/find.ts). For that it asks the page's
// own frames, not the background worker.

import { cleanFound, FIND_PORT, sameOnce, type FoundCaptcha } from "./shared/find.ts";
import type { CaptchaType, Policy } from "./shared/config.ts";
import type { BalanceReply, PopupRequest, PopupState } from "./shared/messages.ts";
import {
  balanceText, COPY, disconnectQuestion, footKey, foundRow, keyPolicyName, moreFound, recentRow, routingLine, settingsRows, skippedText, spentText, statusTile,
  taskHref, tasksHref, viewOf,
  type Tone, type ViewId,
} from "./shared/view.ts";

/** The list shows this many; the rest are behind "All tasks". */
const RECENT_ROWS = 3;
/** The sitekey finder shows this many captchas, and says how many more there are. */
const FOUND_ROWS = 5;
/** How long a copy button says "Copied". */
const COPIED_MS = 1500;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const ask = <T>(msg: PopupRequest): Promise<T> => chrome.runtime.sendMessage(msg);

type Child = Node | string | null | false;
/** An element: its tag with classes ("span.mut"), attributes, children. */
function el(spec: string, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElement {
  const [tag, ...classes] = spec.split(".");
  const node = document.createElement(tag!);
  if (classes.length) node.className = classes.join(" ");
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.append(...children.filter((c): c is Node | string => c !== null && c !== false));
  return node;
}
const link = (text: string, href: string, spec = "a") => el(spec, { href, target: "_blank", rel: "noreferrer" }, text);
const action = (id: string, text: string, spec: string, request: PopupRequest) => {
  const button = el(spec, { type: "button", id }, text) as HTMLButtonElement;
  button.addEventListener("click", () => {
    button.disabled = true;
    void ask(request).finally(() => (button.disabled = false));
  });
  return button;
};

// ---- the parts ---------------------------------------------------------------------

/** The account: the balance on one line, and under it the key, what it spent today and the page where keys are managed. */
function balanceTile(state: PopupState, balance: BalanceReply | null): HTMLElement {
  const { value, note } = balanceText(balance, state.keySource);
  const key = footKey(state.keySource, state.keyName);
  return el(
    "div.acct",
    { id: "balance-tile" },
    el("div.row", {}, el("span.num", { id: "balance" }, value), el("span.mut", {}, COPY.balance.toLowerCase()), el("span.sp"), link(COPY.addCredits, `${state.dashboardBase}/credits`)),
    el(
      "div.keyline",
      { id: "keyline" },
      el("span.key", { title: key.name }, key.label ? `${key.label} ` : "", el("b", { id: "key-name" }, key.name)),
      el("span.spent", { id: "spent", title: COPY.spentNote }, `· ${spentText(state.spentMicros)}`),
      el("span.sp"),
      el("a", { id: "keys", href: `${state.dashboardBase}/keys`, target: "_blank", rel: "noreferrer" }, COPY.keys),
    ),
    note && el("span.mut", { id: "balance-note" }, note),
  );
}

/** "hCaptcha is switched off in Settings", under "Found, not solved", with a button to switch it on (not when config.json switched it off). */
function skippedNote(state: PopupState): HTMLElement | null {
  const type = state.tab.status?.type;
  if (!type) return null;
  const locked = state.settings.locked.types;
  const on = !locked && el("button.link", { type: "button", id: "turn-on" }, COPY.turnOn);
  if (on) on.addEventListener("click", () => void ask({ t: "popup:choose", types: [...state.settings.types, type] }));
  return el("div.skipnote", { id: "skipped" }, el("span", {}, skippedText(type, locked)), on);
}

function pageTile(state: PopupState, view: ViewId): HTMLElement {
  const { tone, label, detail, chip, why, tip, tried } = statusTile(view, state.tab.status, Date.now(), state.providers, found);
  const lamp = el(`span.lamp.${tone satisfies Tone}`, { id: "status-label" }, el("i"), label);
  // Not solved: whether it was charged, beside the word.
  const charge = chip ? el(`span.chip.${chip.tone}`, { id: "charge" }, chip.text) : null;
  // A solve that became a task, solved or not, has a page on the site: a small button to it.
  const href = view === "solved" || view === "failed" ? taskHref(state.dashboardBase, state.tab.status?.taskId ?? null) : null;
  const site = el("span.site", { id: "site" }, state.tab.host || COPY.thisPage);
  // The sitekey finder, folded: this tile is where the page is, and the popup has no room to spare.
  const toggle = found.length > 0 && el("button.link.tog", { type: "button", id: "sitekeys", "aria-expanded": String(foundOpen), "aria-controls": "found" }, COPY.found.toggle);
  if (toggle) toggle.addEventListener("click", () => void chrome.storage.local.set({ sitekeysOpen: !foundOpen }));
  return el(
    "div.tile",
    { id: "status" },
    toggle ? el("div.row", {}, site, el("span.sp"), toggle) : site,
    href || charge
      ? el(
          "div.row",
          {},
          lamp,
          charge,
          el("span.sp"),
          href && el("a.go", { id: "open-task", href, target: "_blank", rel: "noreferrer", title: COPY.openTask, "aria-label": COPY.openTask }),
        )
      : lamp,
    ...(why === undefined
      ? [detail && el("span.mut", { id: "status-detail" }, detail)]
      : [
          el("span.why", { id: "status-why" }, why),
          tip ? el("span.mut", { id: "status-tip" }, tip) : null,
          // What the task tried, under its type; with nothing tried, the type alone.
          tried?.length
            ? el(
                "div.tried",
                { id: "tried" },
                el("span.mut", {}, `${detail} · ${COPY.tried}`),
                ...tried.map((t) => el("div.r", {}, el("span", {}, `${t.n}.`), el("b", {}, t.provider), el("span", {}, t.words), el("span.t", {}, t.time))),
              )
            : el("span.mut", { id: "status-detail" }, detail),
        ]),
    view === "skipped" && skippedNote(state),
    toggle && foundOpen && el("div", { id: "found" }, ...foundList(state)),
  );
}

// ---- Settings ------------------------------------------------------------------------

/** Settings is open in place of the screen. Not kept: the popup opens on the screen. */
let settingsOpen = false;

function openSettings(open: boolean): void {
  settingsOpen = open;
  if (shown) draw(shown);
  document.getElementById(open ? "settings-back" : "gear")?.focus();
}

function settingsScreen(state: PopupState, balance: BalanceReply | null): Child[] {
  const s = state.settings;
  const keyPolicy = balance?.ok ? keyPolicyName(balance.policy) : null;
  const { policies, types } = settingsRows(s, keyPolicy);
  const back = el("button.back", { type: "button", id: "settings-back", "aria-label": COPY.settings.back, title: COPY.settings.back });
  back.addEventListener("click", () => openSettings(false));
  const lockLine = (id: string, field: string) => el("div.lockline", { id }, el("i", { "aria-hidden": "true" }), el("span", {}, COPY.settings.locked(field)));

  const policyRows = policies.map((p) => {
    const input = el("input", { type: "radio", name: "policy", id: `policy-${p.id ?? "key"}`, value: p.id ?? "" }) as HTMLInputElement;
    input.checked = p.checked;
    input.disabled = p.locked;
    input.addEventListener("change", () => void ask({ t: "popup:choose", policy: (p.id as Policy | null) ?? null }));
    return el(
      `label.opt${p.locked ? ".locked" : ""}`,
      { for: input.id },
      input,
      el("span.n", {}, p.name, p.badge ? el("span.badge", { id: "key-policy" }, p.badge) : null),
      el("span.s", {}, p.note),
    );
  });
  const typeRows = types.map((t) => {
    const input = el("input", { type: "checkbox", id: `type-${t.id}`, value: t.id }) as HTMLInputElement;
    input.checked = t.on;
    input.disabled = t.locked;
    input.addEventListener("change", () => {
      const next = input.checked ? [...s.types, t.id] : s.types.filter((x) => x !== t.id);
      void ask({ t: "popup:choose", types: next as CaptchaType[] });
    });
    return el(
      `label.opt.ty${t.on ? "" : ".off"}${t.locked ? ".locked" : ""}`,
      { for: input.id },
      input,
      el("img.ico", { src: t.icon, alt: "", width: "24", height: "24" }),
      el("span.n", {}, t.name),
      el("span.r", {}, COPY.settings.token),
      el("span.s", {}, t.note),
    );
  });

  let saved: HTMLElement;
  if (s.changed) {
    const reset = el("button.link", { type: "button", id: "settings-reset" }, COPY.settings.reset);
    reset.addEventListener("click", () => void ask({ t: "popup:reset" }));
    saved = el("div.saved", { id: "settings-saved" }, el("span", {}, COPY.settings.changed), el("span.sp"), reset);
  } else {
    saved = el("div.saved", { id: "settings-saved" }, el("span", {}, s.locked.policy || s.locked.types ? COPY.settings.rest : COPY.settings.defaults));
  }
  return [
    el("div.sethead", {}, back, el("h1.quiet", {}, COPY.settings.h), el("span.sp"), el("span.mut", {}, COPY.settings.saved)),
    el(
      "section.sec",
      { id: "routing-settings", "aria-labelledby": "routing-h" },
      el("h2", { id: "routing-h" }, COPY.settings.routing),
      el("p.hint", {}, COPY.settings.routingHint),
      s.locked.policy && lockLine("policy-locked", "policy"),
      el("div.opts", { role: "radiogroup", "aria-labelledby": "routing-h" }, ...policyRows),
    ),
    el(
      "section.sec",
      { id: "type-settings", "aria-labelledby": "types-h" },
      el("h2", { id: "types-h" }, COPY.settings.types),
      el("p.hint", {}, COPY.settings.typesHint),
      s.locked.types && lockLine("types-locked", "types"),
      el("div.opts", {}, ...typeRows),
    ),
    saved,
  ];
}

function recentList(state: PopupState): HTMLElement | null {
  if (!state.history.length) return null;
  const now = Date.now();
  const rows = state.history.slice(0, RECENT_ROWS).map((entry) => {
    const row = recentRow(entry, now, state.providers);
    // Whatever the line may have cut (the site's name, a long solver's name), and the exact time.
    const title = [row.host, row.detail, new Date(entry.at).toLocaleString()].filter(Boolean).join(" · ");
    const cells = [
      el(`i.dot.${row.tone}`, { role: "img", "aria-label": row.bad ? COPY.notSolved : COPY.solved }),
      el("span.a", {}, row.site),
      el(row.costTone ? `span.c.${row.costTone}` : "span.c", {}, row.cost),
      el(row.bad ? `span.b.${row.tone}` : "span.b", {}, row.detail),
      el("span.w", {}, row.when),
    ];
    // A line with a task opens its receipt on the site: why this solver, why this price.
    // The mark at its end says so before the pointer is over it.
    const href = taskHref(state.dashboardBase, entry.taskId);
    return href
      ? el("a.item", { href, target: "_blank", rel: "noreferrer", title }, ...cells, el("i.go", { role: "img", "aria-label": COPY.openTask }))
      : el("div.item", { title }, ...cells);
  });
  const all = el("a", { id: "all-tasks", href: tasksHref(state.dashboardBase, state.keyId), target: "_blank", rel: "noreferrer" }, COPY.allTasks);
  return el("div", { id: "recent" }, el("div.row.head", {}, el("span.mut", {}, COPY.recent), el("span.sp"), all), ...rows);
}

/** Puts a text on the clipboard; the button says so for a moment. */
function copyButton(spec: string, attrs: Record<string, string>, label: string, text: string): HTMLButtonElement {
  const button = el(spec, { type: "button", ...attrs }, label) as HTMLButtonElement;
  let back: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener("click", () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        button.textContent = COPY.found.copied;
        clearTimeout(back);
        back = setTimeout(() => (button.textContent = label), COPIED_MS);
      },
      (err) => console.error("[SafeConduct] could not copy:", err),
    );
  });
  return button;
}

/** The sitekey finder's list: the captchas of the page the popup is about, the first few. */
function foundList(state: PopupState): Child[] {
  const caps = found.slice(0, FOUND_ROWS).map((captcha) => {
    const row = foundRow(captcha, state.tab.host);
    return el(
      "div.cap",
      {},
      el("span.kind", {}, row.title),
      el("code.sk", {}, row.sitekey),
      ...row.notes.map((text) => el("span.mut", {}, text)),
      el(
        "div.row",
        {},
        copyButton("button.btn.sm", {}, COPY.found.copy, row.sitekey),
        row.request !== null && copyButton("button.link", { title: COPY.found.requestNote }, COPY.found.request, row.request),
      ),
    );
  });
  return [...caps, found.length > FOUND_ROWS && el("span.mut", { id: "found-more" }, moreFound(found.length - FOUND_ROWS))];
}

/** The list as a tile of its own, on the screens without the page's tile. Nothing when the page has no captcha. */
function foundTile(state: PopupState): HTMLElement | null {
  return found.length ? el("div.tile", { id: "found" }, el("span.mut", {}, COPY.found.h), ...foundList(state)) : null;
}

const note = (tone: "bad" | "warn", h: string, p: string, button?: HTMLElement) => el(`div.note.${tone}`, { id: "note" }, el("b", {}, h), el("span", {}, p), button ?? null);
const connectButton = () => action("connect", COPY.first.button, "button.btn.pri.full", { t: "popup:connect" });

function screen(state: PopupState, view: ViewId, balance: BalanceReply | null): Child[] {
  const site = new URL(state.dashboardBase).host;
  // Where the page's tile is, the sitekey finder is folded into it; elsewhere it is a tile of its own.
  const sitekeys = foundTile(state);
  if (settingsOpen && state.keySource !== "none") return settingsScreen(state, balance);
  switch (view) {
    case "first":
      return [el("h1", {}, COPY.first.h), el("p", {}, COPY.first.p), el("p", {}, COPY.first.sends), connectButton(), el("span.mut", {}, COPY.first.note), sitekeys];
    case "waiting":
      return [el("h1", {}, COPY.waiting.h), el("p", {}, COPY.waiting.p(site)), action("reopen", COPY.waiting.link, "button.link", { t: "popup:reopen" }), sitekeys];
    case "gone":
      return [note("bad", COPY.gone.note.h, COPY.gone.note.p), el("h1", {}, COPY.gone.h), el("p", {}, COPY.gone.p), connectButton(), sitekeys];
    case "off":
      return [el("h1.quiet", {}, COPY.off.h), el("p", {}, COPY.off.p), balanceTile(state, balance), sitekeys];
    case "nocredits":
      return [
        note("bad", COPY.nocredits.h, COPY.nocredits.p, link(COPY.nocredits.button, `${state.dashboardBase}/credits`, "a.btn.pri")),
        balanceTile(state, balance),
        pageTile(state, view),
      ];
    case "cap":
      return [
        note("warn", COPY.cap.h, COPY.cap.p, link(COPY.cap.button, `${state.dashboardBase}/keys`, "a.btn.pri")),
        balanceTile(state, balance),
        pageTile(state, view),
      ];
    default:
      return [balanceTile(state, balance), pageTile(state, view), recentList(state)];
  }
}

// ---- drawing -----------------------------------------------------------------------

/** The sitekey finder's list for the page the popup is about. */
let found: FoundCaptcha[] = [];
/** Is the list unfolded in the page's tile? Kept in the profile (`sitekeysOpen`). */
let foundOpen = false;
/** The open question to the page's frames. */
let finder: chrome.runtime.Port | undefined;
/** What is on screen, to draw again when the finder's list changes. */
let shown: PopupState | null = null;

/**
 * Asks every frame of the tab for its captchas. A frame answers when it can, so the
 * list on screen is replaced by the first answer and grows with the others; no
 * answer at all (a page the extension does not run on) is an empty list.
 */
function find(tab: number | null): void {
  finder?.disconnect();
  finder = undefined;
  const set = (list: FoundCaptcha[]) => {
    const changed = JSON.stringify(list) !== JSON.stringify(found);
    found = list;
    if (changed && shown) draw(shown);
  };
  if (tab === null) return set([]);
  let first = true;
  try {
    const port = chrome.tabs.connect(tab, { name: FIND_PORT });
    finder = port;
    port.onMessage.addListener((answer: unknown) => {
      if (port !== finder) return;
      set(sameOnce([...(first ? [] : found), ...cleanFound(answer)]));
      first = false;
    });
    port.onDisconnect.addListener(() => {
      // Reading it says the error was seen: a tab with nobody to answer is no failure.
      void chrome.runtime.lastError;
      if (port !== finder) return;
      finder = undefined;
      if (first) set([]);
    });
  } catch {
    set([]);
  }
}

let balance: BalanceReply | null = null;
/** What the balance on screen belongs to: the key, and the last solve it has seen. */
let balanceFor = "";
let ticking: ReturnType<typeof setInterval> | undefined;
/** Disconnect was pressed and its question is on screen. */
let confirming = false;

/** The footer; or, in its place, the question Disconnect asks. */
function drawFoot(state: PopupState): void {
  // A key from config.json is not this popup's to forget.
  const ours = state.keySource === "connection";
  if (!ours) confirming = false;
  $("foot-main").hidden = confirming;
  $("confirm").hidden = !confirming;

  // Settings has the whole popup below the top bar.
  $("foot").hidden = state.keySource === "none" || settingsOpen;
  const keyPolicy = balance?.ok ? keyPolicyName(balance.policy) : null;
  $("routing").textContent = routingLine(state.settings, keyPolicy);
  $("routing").title = COPY.settings.open;
  $("version").textContent = `v${chrome.runtime.getManifest().version}`;
  $("disconnect").textContent = COPY.disconnect;
  $("disconnect").hidden = !ours;

  const question = disconnectQuestion(state.keyName);
  $("confirm-h").textContent = question.h;
  $("confirm-p").textContent = question.p;
  $("disconnect-no").textContent = question.no;
  $("disconnect-yes").textContent = question.yes;
}

function draw(state: PopupState): void {
  shown = state;
  const view = viewOf({ ...state, status: state.tab.status });
  const connected = state.keySource !== "none";
  document.body.dataset["view"] = view;

  $("power").hidden = !connected;
  $("gear").hidden = !connected;
  $("gear").classList.toggle("dot", state.settings.changed);
  $("gear").title = COPY.settings.open;
  $("gear").setAttribute("aria-label", state.settings.changed ? `${COPY.settings.open} (changed)` : COPY.settings.open);
  $("gear").setAttribute("aria-expanded", String(settingsOpen && connected));
  if (!connected) settingsOpen = false;
  document.body.dataset["settings"] = String(settingsOpen);
  $<HTMLInputElement>("switch").checked = state.enabled;
  $("power-word").textContent = state.enabled ? "On" : "Off";

  drawFoot(state);

  // Drawing replaces every element: the one that had the focus gets it back by its id.
  const focused = $("main").contains(document.activeElement) ? document.activeElement?.id : "";
  $("main").replaceChildren(...screen(state, view, balance).filter((c): c is Node => c instanceof Node));
  if (focused) document.getElementById(focused)?.focus();

  // "6 s so far" counts on.
  clearInterval(ticking);
  ticking = undefined;
  if (view === "solving") {
    ticking = setInterval(() => {
      const detail = document.getElementById("status-detail");
      if (detail) detail.textContent = statusTile(view, state.tab.status, Date.now(), state.providers).detail;
    }, 1000);
  }
}

/** The tab the popup is about: the one it was opened over (or `?tab=<id>`, for a popup opened as a page). */
async function tabId(): Promise<number | null> {
  const named = Number.parseInt(new URLSearchParams(location.search).get("tab") ?? "", 10);
  if (Number.isInteger(named)) return named;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id ?? null;
}

async function show(): Promise<void> {
  const tab = await tabId();
  const [state, kept] = await Promise.all([ask<PopupState>({ t: "popup:state", tabId: tab }), chrome.storage.local.get("sitekeysOpen")]);
  foundOpen = kept["sitekeysOpen"] === true;
  find(tab);
  const key = state.keySource === "none" ? "" : `${state.keySource}/${state.keyName}/${state.history[0]?.at ?? 0}`;
  const stale = key !== balanceFor;
  if (stale) {
    balanceFor = key;
    balance = null;
  }
  draw(state);
  recheck(state);
  if (!stale || !key) return;
  const reply = await ask<BalanceReply>({ t: "popup:balance" });
  // Unless something else changed meanwhile: then that change's own read is on its way.
  if (balanceFor !== key) return;
  balance = reply;
  draw(state);
}

/** The tasks already asked about while this popup is open: each is asked once. */
const rechecked = new Set<string>();

/**
 * Solves whose task was made but whose end was not seen (the page's, and the lines
 * on screen): the worker asks the API once how each ended. What it learns lands in
 * the profile, and the popup draws itself again.
 */
function recheck(state: PopupState): void {
  const entries = [state.tab.status, ...state.history.slice(0, RECENT_ROWS)];
  const open = entries.filter((e) => e && e.taskId && e.open === true && !e.late && !rechecked.has(e.taskId));
  const ids = [...new Set(open.map((e) => e!.taskId!))];
  if (!ids.length) return;
  for (const id of ids) rechecked.add(id);
  void ask({ t: "popup:recheck", taskIds: ids });
}

// One drawing at a time, and one more after it when something changed meanwhile.
let drawing: Promise<void> | null = null;
let again = false;
function refresh(): void {
  if (drawing) {
    again = true;
    return;
  }
  drawing = show()
    .catch((err) => console.error("[SafeConduct]", err))
    .finally(() => {
      drawing = null;
      if (again) {
        again = false;
        refresh();
      }
    });
}

$<HTMLInputElement>("switch").addEventListener("change", (e) => {
  void ask({ t: "popup:enable", enabled: (e.target as HTMLInputElement).checked });
});

// Disconnect forgets the key here and leaves it active in the account, so it asks
// once and says so. The question takes the footer's place; Cancel has the focus.
function askToDisconnect(asking: boolean): void {
  confirming = asking;
  $("foot-main").hidden = asking;
  $("confirm").hidden = !asking;
  $(asking ? "disconnect-no" : "disconnect").focus();
}
$("disconnect").addEventListener("click", () => askToDisconnect(true));
$("gear").addEventListener("click", () => openSettings(!settingsOpen));
$("routing").addEventListener("click", () => openSettings(true));
$("disconnect-no").addEventListener("click", () => askToDisconnect(false));
$("disconnect-yes").addEventListener("click", () => {
  confirming = false;
  void ask({ t: "popup:disconnect" });
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (confirming) {
    e.preventDefault();
    askToDisconnect(false);
  } else if (settingsOpen) {
    e.preventDefault();
    openSettings(false);
  }
});
chrome.storage.onChanged.addListener(refresh);
refresh();
