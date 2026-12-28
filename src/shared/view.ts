// What the popup shows: which of its ten screens, and the words on them. Pure
// functions, no browser API, so the tests can read every sentence.
//
//   first      not connected: one button
//   waiting    the connect page is open in a tab
//   gone       the connected key was refused: connect again
//   idle       connected and on; no captcha on the page, or one that waits for the site to ask
//   solving    a captcha on the page is being solved
//   solved     who solved it, the price, the time
//   failed     not solved
//   nocredits  not solved: the balance is too low
//   cap        not solved: the key's spending limit is reached
//   skipped    a captcha was found whose type is switched off in Settings or config.json
//   off        the switch is off
//
// Beside them, Settings (policy and captcha types), and the words of the note the
// content script shows in the page's corner.

import { taskFields } from "./api.ts";
import { CAPTCHA_TYPES, type CaptchaType, type KeySource, type Policy } from "./config.ts";
import { taskType } from "./detect.ts";
import type { FoundCaptcha } from "./find.ts";
import type { BalanceReply, HistoryEntry, SettingsState, SignalState, SolveDetail } from "./messages.ts";
import { providerName, type Names } from "./providers.ts";
import { hostOf } from "./sites.ts";
import { spentMoney } from "./spend.ts";

export type ViewId = "first" | "waiting" | "gone" | "idle" | "solving" | "solved" | "failed" | "nocredits" | "cap" | "skipped" | "off";
export type Tone = "idle" | "warn" | "good" | "bad";

/** The latest captcha on a tab, as the background worker keeps it for the popup and the toolbar. */
export interface TabStatus {
  /** "skipped": found, but its type is switched off, so nothing was sent. */
  state: SignalState | "skipped";
  type: CaptchaType;
  taskId: string | null;
  provider: string | null;
  /** US dollars, as the API's decimal string. */
  cost: string | null;
  ms: number | null;
  /** The error's code, when it failed. */
  error: string | null;
  /** When this state began. */
  since: number;
  /**
   * The task's end was not seen (the wait ran out, the extension lost track): it may
   * still finish and be charged. Absent in what versions before 0.2.8 saved.
   */
  open?: boolean;
  /** The solvers the task tried, in order, as far as the extension saw. */
  tried?: Tried[];
  /** How the task ended, read from the API after the page stopped waiting. */
  late?: Late | null;
}

/** One attempt of a task: the solver, its error code (null for the one that solved it), how long it took. */
export interface Tried {
  provider: string;
  code: string | null;
  ms: number;
}

/** How a task whose end was not seen ended after all. */
export interface Late {
  status: "solved" | "failed";
  provider: string | null;
  /** US dollars, as the API's decimal string; what a solved task was charged. */
  cost: string | null;
  /** The failed task's error code. */
  code: string | null;
}

export function viewOf(s: { enabled: boolean; keySource: KeySource; gone: boolean; pending: boolean; status: TabStatus | null }): ViewId {
  if (s.keySource === "none") return s.pending ? "waiting" : s.gone ? "gone" : "first";
  if (!s.enabled) return "off";
  if (!s.status || s.status.state === "detected") return "idle";
  if (s.status.state === "skipped") return "skipped";
  if (s.status.state === "solving") return "solving";
  if (s.status.state === "solved") return "solved";
  if (s.status.error === "INSUFFICIENT_BALANCE") return "nocredits";
  if (s.status.error === "SPEND_CAP_REACHED") return "cap";
  return "failed";
}

export const COPY = {
  first: {
    h: "Captchas, solved in this browser",
    p: "Connect your SafeConduct account. Each captcha is sent to a solver that works for the site and paid from your balance.",
    // What leaves the browser, said before the button that agrees to it (the Chrome Web Store asks for it here, not only in the policy).
    sends: "To solve a captcha, the extension sends SafeConduct and the solver the page's address, the captcha's details and your browser's user agent.",
    button: "Connect your account",
    note: "Solving needs a SafeConduct account.",
  },
  waiting: {
    h: "Finish in the tab we opened",
    p: (site: string) => `Sign in on ${site} and create this browser's key. This window updates by itself when you are done.`,
    link: "Open the tab again",
  },
  gone: {
    // The API refused the key: removed under Keys, or given a new secret for another browser. The same from here.
    note: { h: "This browser is no longer connected", p: "Its key was removed from your account, or connected in another browser." },
    h: "Connect again",
    p: "You will create a new key for this browser.",
    button: "Connect your account",
  },
  off: { h: "The extension is off", p: "Captchas are left alone and nothing is spent. Switch it on to solve again." },
  nocredits: { h: "Your balance is too low to solve", p: "The captcha on this page was left alone.", button: "Add credits" },
  // The limit's amount is the key's, in the dashboard; the extension does not know it, so it prints none.
  cap: {
    h: "Today's spending limit is reached",
    p: "Solving starts again at midnight UTC. You can raise the limit in the dashboard.",
    button: "Change the limit",
  },
  balance: "Balance",
  addCredits: "Add credits",
  recent: "Recent solves",
  // The arrow: the link leaves the popup for a page of the site.
  allTasks: "All tasks ↗",
  keys: "Keys ↗",
  key: "Key",
  spentNote: "Spent by this browser's solves since midnight UTC, when the key's daily limit starts again.",
  solved: "Solved",
  notSolved: "Not solved",
  // The small button beside a solve, and the mark on a recent line: the task's page on the site.
  openTask: "Open this task on SafeConduct",
  // Under a failed solve's reason: the solvers its task tried.
  tried: "solvers tried",
  disconnect: "Disconnect",
  thisPage: "This page",
  skipped: "Found, not solved",
  turnOn: "Turn on",
  settings: {
    open: "Settings",
    back: "Back",
    h: "Settings",
    saved: "Saved in this browser",
    routing: "Routing",
    routingHint: "How SafeConduct picks a solver for this browser's captchas. It always skips solvers that fail too often on the site.",
    types: "Captchas to solve",
    typesHint: "Off: the captcha is still found and shown here, but not sent and not charged.",
    token: "Token",
    locked: (field: string) => `Set in config.json ("${field}"). Change it there.`,
    changed: "You changed settings here.",
    reset: "Back to defaults",
    defaults: "All values are the defaults.",
    rest: "The rest are the defaults.",
    keysNote: "Change it under Keys.",
  },
  // The sitekey finder: the captchas on the page the popup is about, to copy from.
  found: {
    h: "Sitekeys on this page",
    // On the page's tile, where the list is folded: the button that unfolds it.
    toggle: "Sitekeys",
    copy: "Copy sitekey",
    copied: "Copied",
    request: "Copy as API request",
    requestNote: "The JSON body for POST /v1/tasks/solve, for this captcha.",
  },
} as const;

const TYPE_NAMES: Record<string, string> = {
  recaptcha_v2: "reCAPTCHA v2",
  recaptcha_v2_enterprise: "reCAPTCHA v2 Enterprise",
  recaptcha_v3: "reCAPTCHA v3",
  recaptcha_v3_enterprise: "reCAPTCHA v3 Enterprise",
  hcaptcha: "hCaptcha",
  turnstile: "Turnstile",
};
export const typeName = (type: string): string => TYPE_NAMES[type] ?? type;

export const money = (amount: string): string => `$${amount}`;

/**
 * The balance in dollars and cents. The API sends it to a millionth of a dollar; the
 * rest is cut off, not rounded, so the popup never shows more than there is. A price
 * keeps every digit (money): a solve costs a fraction of a cent.
 */
export function balanceMoney(amount: string): string {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(amount);
  return m ? `$${m[1]}.${(m[2] ?? "").padEnd(2, "0").slice(0, 2)}` : money(amount);
}
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** How long ago, with the word: a bare "4 min" could as well be how long the solve took. */
export function ago(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / (24 * 60))} d ago`;
}

/**
 * A site's name for one line of the list. A leading "www." is left out. A name
 * longer than `max` characters is cut from the left, at a dot where one fits, so
 * the end stays: that is the part that says whose site it is.
 */
export function shortHost(host: string, max = 30): string {
  const name = /^www\.[^.]+\./.test(host) ? host.slice(4) : host;
  if (name.length <= max) return name;
  const labels = name.split(".");
  for (let i = 1; i < labels.length; i++) {
    const end = labels.slice(i).join(".");
    if (end.length + 1 <= max) return `…${end}`;
  }
  return `…${name.slice(1 - max)}`;
}

// ---- why a solve failed, in plain words -------------------------------------------
// The customer is told what they can act on: their proxy, their own key at a solver,
// their balance, their connection. What goes wrong with SafeConduct's own accounts at
// the solvers (no balance there, a refused key, a ban, a malformed answer) and our
// own errors are ours to fix, so they all read as "no solver", never by their code.

interface Words {
  why: string;
  tip?: string;
  /** For a line of the recent list. */
  short: string;
}
const AGAIN = "Reload the page to try again.";
const NO_SOLVER: Words = { why: "No solver could solve this captcha.", tip: AGAIN, short: "no solver could solve it" };
const NOT_TAKEN: Words = { why: "SafeConduct couldn't take this captcha.", short: "not accepted" };

/** A task that ended in failure, by its code. */
const TASK_WORDS: Record<string, Words> = {
  TIMEOUT: { why: "The solvers took too long.", tip: AGAIN, short: "too slow" },
  BAD_PROXY: { why: "The solver couldn't use your proxy.", tip: "Check the proxy in config.json.", short: "proxy failed" },
  PROXY_BANNED: { why: "The site blocked your proxy.", tip: "Try another proxy.", short: "proxy blocked" },
  OWN_KEY_REJECTED: { why: "The solver refused your own key for it.", tip: "Check your solver keys on SafeConduct.", short: "your solver key was refused" },
  OWN_KEY_NO_BALANCE: { why: "Your own key at the solver has no balance left.", tip: "Top it up at the solver.", short: "your solver key is empty" },
  BAD_PARAMS: NOT_TAKEN,
  BAD_URL: NOT_TAKEN,
  UNSUPPORTED_TYPE: NOT_TAKEN,
};

/** A solve that never became a task, by its code. */
const NO_TASK_WORDS: Record<string, Words> = {
  NETWORK: { why: "Couldn't reach SafeConduct.", tip: "Check your connection, then reload the page.", short: "couldn't reach SafeConduct" },
  EXTENSION_ERROR: { why: "The extension stopped before the solve started.", tip: AGAIN, short: "the extension stopped" },
  BAD_RESPONSE: { why: "SafeConduct answered with an error.", tip: AGAIN, short: "not solved" },
  INSUFFICIENT_BALANCE: { why: "Your balance is too low for this solve.", short: "balance too low" },
  SPEND_CAP_REACHED: { why: "Today's spending limit is reached.", short: "spending limit reached" },
  RATE_LIMITED: { why: "Too many solves at once.", tip: AGAIN, short: "too many at once" },
  TOO_MANY_IN_FLIGHT: { why: "Too many solves at once.", tip: AGAIN, short: "too many at once" },
  UNAUTHORIZED: { why: "SafeConduct refused this browser's key.", short: "key refused" },
  FORBIDDEN: { why: "SafeConduct refused this key for this solve.", short: "key refused" },
  NO_API_KEY: { why: "There is no key to solve with.", short: "no key" },
  INVALID_SITEKEY: { why: "The page's sitekey is not a real one.", short: "sitekey not real" },
  DISABLED: { why: "The extension is off for this site.", short: "off for this site" },
  BAD_PARAMS: NOT_TAKEN,
  BAD_URL: NOT_TAKEN,
  UNSUPPORTED_TYPE: NOT_TAKEN,
};
const NO_SOLVER_NOW: Words = { why: "No solver is available right now.", tip: AGAIN, short: "no solver available" };
const REFUSED: Words = { why: "SafeConduct refused the request.", short: "not solved" };

/** One attempt, in a few words. */
const ATTEMPT_WORDS: Record<string, string> = {
  UNSOLVABLE: "couldn't solve it",
  TIMEOUT: "took too long",
  BAD_PROXY: "couldn't use your proxy",
  PROXY_BANNED: "your proxy was blocked",
  OWN_KEY_REJECTED: "refused your key",
  OWN_KEY_NO_BALANCE: "your key has no balance",
};
const attemptWords = (code: string | null): string => (code === null ? "solved it" : ATTEMPT_WORDS[code] ?? "not available");

// No answer came, or one that could not be read: the task, if there is one, may still
// finish. Every other failure is certain, and a task is charged only when solved.
const OPEN_ENDED = /^(TIMEOUT|NETWORK|BAD_RESPONSE|EXTENSION_ERROR|HTTP_\d+)$/;

type Charge = { tone: "ok" | "warn"; text: string } | null;

/** Everything said about one failed solve, for the tile and for its line in the list. */
interface Failure {
  tone: Tone;
  label: string;
  chip: Charge;
  why: string;
  tip?: string;
  short: string;
  /** The recent line's price column. */
  cost: string;
  costTone: "warn" | "mut" | null;
}

function failure(f: { error: string | null; taskId: string | null; open?: boolean; late?: Late | null }, names: Names): Failure {
  const code = f.error ?? "";
  const late = f.late ?? null;
  if (late?.status === "solved") {
    const who = late.provider === null ? "A solver" : providerName(late.provider, names);
    return {
      tone: "warn",
      label: "Solved too late",
      chip: { tone: "warn", text: late.cost === null ? "Charged" : `Charged ${money(late.cost)}` },
      why: `${who} solved it after the page stopped waiting, so the page didn't get the answer.`,
      tip: "Reload the page to solve it again.",
      short: "solved too late",
      cost: late.cost === null ? "charged" : money(late.cost),
      costTone: "warn",
    };
  }
  const notCharged = { chip: { tone: "ok", text: "Not charged" } as Charge, cost: "not charged", costTone: "mut" as const };
  if (f.taskId !== null) {
    const open = late === null && (f.open ?? OPEN_ENDED.test(code));
    if (open) {
      const lost = code === "EXTENSION_ERROR";
      return {
        tone: "warn",
        label: lost ? "Lost track" : "No answer yet",
        chip: { tone: "warn", text: "May be charged" },
        why: lost
          ? "The extension stopped watching before the solve ended. The task may still finish."
          : code === "TIMEOUT"
            ? "No answer in time. The task may still finish."
            : "The extension couldn't read how the task ended. It may still finish.",
        tip: "Open the task to see how it ended.",
        short: lost ? "lost track" : "no answer yet",
        cost: "may be charged",
        costTone: "warn",
      };
    }
    const words = TASK_WORDS[late?.code ?? code] ?? NO_SOLVER;
    return { tone: "bad", label: COPY.notSolved, ...notCharged, ...words };
  }
  const words = NO_TASK_WORDS[code] ?? (/^(PROVIDER_|NO_PROVIDER|INTERNAL$)/.test(code) ? NO_SOLVER_NOW : /^HTTP_\d+$/.test(code) ? NO_TASK_WORDS["BAD_RESPONSE"]! : REFUSED);
  // Nothing came back: whether the request got through is not known, so the charge is not spoken of.
  const unknown = OPEN_ENDED.test(code);
  return { tone: "bad", label: COPY.notSolved, ...(unknown ? { chip: null, cost: "—", costTone: null } : notCharged), ...words };
}

export interface StatusTile {
  tone: Tone;
  label: string;
  detail: string;
  /** Not solved: whether it was charged. */
  chip?: { tone: "ok" | "warn"; text: string };
  /** Not solved: why, and what to do. */
  why?: string;
  tip?: string;
  /** Not solved: the solvers the task tried. */
  tried?: Array<{ n: number; provider: string; words: string; time: string }>;
}

/** The "this page" tile: a lamp, a word, and one line of detail. */
export function statusTile(
  view: ViewId,
  status: TabStatus | null,
  now: number,
  names: Names = {},
  found: FoundCaptcha[] = [],
): StatusTile {
  if (!status) {
    // Nothing was solved here, but the finder lists a captcha (one that waits for the site to ask, say).
    // A sitekey that only stands in the page's code is no captcha on the page.
    const widgets = found.filter((c) => !c.fromCode);
    if (widgets.length) return { tone: "idle", label: "Captcha found", detail: [...new Set(widgets.map((c) => typeName(taskType(c.p))))].join(", ") };
    return { tone: "idle", label: "No captcha on this page", detail: "" };
  }
  const type = typeName(status.type);
  if (view === "solving") {
    return { tone: "warn", label: "Solving", detail: `${type} · ${Math.max(0, Math.floor((now - status.since) / 1000))} s so far` };
  }
  if (view === "solved") {
    const solver = status.provider === null ? null : providerName(status.provider, names);
    const parts = [type, solver, status.cost === null ? null : money(status.cost), status.ms === null ? null : seconds(status.ms)];
    return { tone: "good", label: "Solved", detail: parts.filter(Boolean).join(" · ") };
  }
  if (view === "nocredits" || view === "cap") return { tone: "bad", label: COPY.notSolved, detail: type, chip: { tone: "ok", text: "Not charged" } };
  if (view === "failed") {
    const f = failure(status, names);
    return {
      tone: f.tone,
      label: f.label,
      detail: type,
      ...(f.chip ? { chip: f.chip } : {}),
      why: f.why,
      ...(f.tip ? { tip: f.tip } : {}),
      tried: (status.tried ?? []).map((t, i) => ({ n: i + 1, provider: providerName(t.provider, names), words: attemptWords(t.code), time: seconds(t.ms) })),
    };
  }
  if (view === "skipped") return { tone: "idle", label: COPY.skipped, detail: "" };
  // Found, and waiting: an invisible captcha is solved when the site asks for a token.
  return { tone: "idle", label: "Captcha found", detail: type };
}

/** Under "Found, not solved": which type, where it is switched off, and that nothing was spent. */
export const skippedText = (type: CaptchaType, inFile: boolean): string =>
  `${typeName(type)} is switched off in ${inFile ? "config.json" : "Settings"}. Nothing was sent or charged.`;

// ---- Settings and the routing line ---------------------------------------------------

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * The key's own policy as the balance's answer names it ("balanced", "pinned"), with a
 * capital; null when the API does not say (an API before 0.3's). Never sent back: a
 * task without a policy is routed by the key's own anyway.
 */
export function keyPolicyName(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const name = v.trim().replace(/[_-]+/g, " ").slice(0, 30);
  return name ? capital(name) : null;
}

/** The policy in force, in a word: the one chosen or set, else the key's own, named when known. */
export function policyLabel(policy: Policy | null, keyPolicy: string | null): string {
  if (policy) return capital(policy);
  return keyPolicy ? `${keyPolicy} (key)` : POLICY_WORDS.key.name;
}

/** The footer's line, which opens Settings: "Balanced (key) · 6 of 6 types". */
export const routingLine = (s: { policy: Policy | null; types: readonly CaptchaType[] }, keyPolicy: string | null): string =>
  `${policyLabel(s.policy, keyPolicy)} · ${s.types.length} of ${CAPTCHA_TYPES.length} types`;

const POLICY_WORDS = {
  key: { name: "Key's setting", note: "What this key has on safeconduct.ai." },
  balanced: { name: "Balanced", note: "Best mix of price, speed and success." },
  cheapest: { name: "Cheapest", note: "Lowest price among solvers that work on the site." },
  fastest: { name: "Fastest", note: "Quickest solvers that work on the site." },
} as const;

const TYPE_ROWS: Record<CaptchaType, { name: string; note: string; icon: string }> = {
  recaptcha_v2: { name: "reCAPTCHA v2", note: "Checkbox and invisible", icon: "icons/type-recaptcha.png" },
  recaptcha_v2_enterprise: { name: "reCAPTCHA v2 Enterprise", note: "Checkbox and invisible, Enterprise sitekeys", icon: "icons/type-recaptcha.png" },
  recaptcha_v3: { name: "reCAPTCHA v3", note: "Score-based, no box to click", icon: "icons/type-recaptcha.png" },
  recaptcha_v3_enterprise: { name: "reCAPTCHA v3 Enterprise", note: "Score-based, Enterprise sitekeys", icon: "icons/type-recaptcha.png" },
  hcaptcha: { name: "hCaptcha", note: "Checkbox and invisible", icon: "icons/type-hcaptcha.png" },
  turnstile: { name: "Cloudflare Turnstile", note: "Managed, non-interactive and invisible", icon: "icons/type-turnstile.png" },
};

export interface PolicyRow {
  /** null: the key's own policy (nothing is sent). */
  id: Policy | null;
  name: string;
  /** Beside the name: the key's policy, when the API named it. */
  badge: string | null;
  note: string;
  checked: boolean;
  locked: boolean;
}
export interface TypeRow {
  id: CaptchaType;
  name: string;
  note: string;
  icon: string;
  on: boolean;
  locked: boolean;
}

/** Settings' two lists: the four policies and the six captcha types. */
export function settingsRows(s: SettingsState, keyPolicy: string | null): { policies: PolicyRow[]; types: TypeRow[] } {
  const key = POLICY_WORDS.key;
  const policies: PolicyRow[] = [
    {
      id: null,
      name: key.name,
      badge: keyPolicy,
      note: keyPolicy ? `What this key has on safeconduct.ai: ${keyPolicy}. ${COPY.settings.keysNote}` : `${key.note} ${COPY.settings.keysNote}`,
      checked: s.policy === null,
      locked: s.locked.policy,
    },
    ...(["balanced", "cheapest", "fastest"] as const).map((id) => ({
      id,
      name: POLICY_WORDS[id].name,
      badge: null,
      note: POLICY_WORDS[id].note,
      checked: s.policy === id,
      locked: s.locked.policy,
    })),
  ];
  const types = CAPTCHA_TYPES.map((id) => ({ id, ...TYPE_ROWS[id], on: s.types.includes(id), locked: s.locked.types }));
  return { policies, types };
}

// ---- the note in the page's corner ----------------------------------------------------

export interface NoteWords {
  tone: "warn" | "good" | "bad";
  title: string;
  sub: string;
}

/**
 * What the note in the page's corner says, or null for no note: a captcha found and
 * not yet asked for, or a failure where nothing was tried (a sitekey that is not one,
 * a page that went away). Never the price: the note is on the site's page.
 */
export function noteWords(state: SignalState, d: SolveDetail, names: Names): NoteWords | null {
  const type = typeName(d.type);
  if (state === "solving") return { tone: "warn", title: "Solving captcha…", sub: `${type} · SafeConduct` };
  if (state === "solved") {
    const parts = [type, d.provider === null ? null : providerName(d.provider, names), d.ms === null ? null : seconds(d.ms)];
    return { tone: "good", title: "Captcha solved", sub: parts.filter(Boolean).join(" · ") };
  }
  if (state !== "failed") return null;
  const code = d.error?.code ?? "";
  if (code === "INVALID_SITEKEY" || code === "ABANDONED" || code === "DISABLED") return null;
  const f = failure({ error: code || null, taskId: d.taskId }, names);
  return { tone: f.tone === "warn" ? "warn" : "bad", title: f.tone === "warn" ? f.label : "Captcha not solved", sub: [f.why, f.tip].filter(Boolean).join(" ") };
}

export interface RecentRow {
  /** The site's name as the line shows it. */
  site: string;
  /** The whole name, for the line's tooltip. */
  host: string;
  cost: string;
  detail: string;
  when: string;
  bad: boolean;
  /** The dot: solved, not solved, or not known yet. */
  tone: "good" | "bad" | "warn";
  /** The price column, when it holds words about the charge instead of a price. */
  costTone: "warn" | "mut" | null;
}

/**
 * One line of the recent list. How long the solve took is not on it: the page's
 * tile says it while the solve is fresh, and the task's receipt keeps it.
 */
export function recentRow(h: HistoryEntry, now: number, names: Names = {}): RecentRow {
  const common = { site: h.site ? shortHost(h.site) : "(no site)", host: h.site, when: ago(now - h.at) };
  if (h.status === "solved") {
    const detail = [typeName(h.type), h.provider === null ? null : providerName(h.provider, names)].filter(Boolean).join(" · ");
    return { ...common, cost: h.cost !== null ? money(h.cost) : "—", detail, bad: false, tone: "good", costTone: null };
  }
  const f = failure(h, names);
  return { ...common, cost: f.cost, detail: `${typeName(h.type)} · ${f.short}`, bad: true, tone: f.tone === "warn" ? "warn" : "bad", costTone: f.costTone };
}

export interface FoundRow {
  /** The type, and what the API is told about the widget beside its sitekey. */
  title: string;
  sitekey: string;
  notes: string[];
  /** What "Copy as API request" copies: the body for POST /v1/tasks/solve. Null when the type is not known. */
  request: string | null;
}

/** One captcha of the sitekey finder. `tabHost`: the site of the page the popup is about. */
export function foundRow(c: FoundCaptcha, tabHost: string): FoundRow {
  const { p } = c;
  const quoted = (name: string, value: string | undefined) => (value ? `${name} “${value}”` : null);
  // A reCAPTCHA sitekey read from the page's code: which reCAPTCHA is not known, so no version and no request.
  const versionUnknown = c.fromCode === true && p.kind === "recaptcha";
  const parts = [
    versionUnknown ? "reCAPTCHA" : typeName(taskType(p)),
    // reCAPTCHA v3 is never visible: the word would say nothing.
    p.invisible && p.version !== "v3" ? "invisible" : null,
    quoted("action", p.action),
    quoted("cData", p.cdata),
  ];
  const host = hostOf(c.pageUrl);
  const inCode = "Read from the page's code: the widget is not on the page yet.";
  const notes = [
    c.fromCode ? (versionUnknown ? `${inCode} Whether it is v2 or v3 shows once it is.` : inCode) : null,
    c.wall ? "This is Cloudflare's own check in front of the site, not a captcha on the site's page. The extension does not solve it." : null,
    c.maybeV3 ? "Could also be reCAPTCHA v3: the two look the same until the page runs the check." : null,
    tabHost && host && host !== tabHost ? `In a frame from ${shortHost(host)}. The request names the frame's address.` : null,
  ];
  return {
    title: parts.filter(Boolean).join(" · "),
    sitekey: p.sitekey,
    notes: notes.filter((n): n is string => n !== null),
    request: versionUnknown ? null : JSON.stringify(taskFields(p, c.pageUrl), null, 2),
  };
}

/** Under the finder's list, when it is cut. */
export const moreFound = (n: number): string => `and ${n} more`;

/** A task's receipt on the site; null for a solve that never became a task. */
export const taskHref = (dashboardBase: string, taskId: string | null): string | null =>
  taskId ? `${dashboardBase}/tasks?task=${encodeURIComponent(taskId)}` : null;

/** The site's task log, for this browser's key when its id is known. */
export const tasksHref = (dashboardBase: string, keyId: string | null): string =>
  keyId ? `${dashboardBase}/tasks?key=${encodeURIComponent(keyId)}` : `${dashboardBase}/tasks`;

/**
 * The footer's words for the key in use. A connected key's name is whatever its
 * owner typed ("Extension", "Work laptop"), so "Key" goes in front of it.
 */
export function footKey(source: KeySource, keyName: string | null): { label: string; name: string } {
  if (source === "config") return { label: "", name: "Key from config.json" };
  return keyName ? { label: COPY.key, name: keyName } : { label: "", name: "This browser's key" };
}

/** What the key spent today, after its name. */
export const spentText = (micros: number): string => `${spentMoney(micros)} today`;

/** Asked once before the key is forgotten: what Disconnect leaves behind. */
export function disconnectQuestion(keyName: string | null): { h: string; p: string; no: string; yes: string } {
  const key = keyName ? `The key “${keyName}”` : "Its key";
  return { h: "Disconnect this browser?", p: `${key} stays in your account until you remove it under Keys.`, no: "Cancel", yes: COPY.disconnect };
}

/** The balance tile's number, or a dash and the reason there is none. `null`: still being read. */
export function balanceText(reply: BalanceReply | null, source: KeySource): { value: string; note: string } {
  if (!reply) return { value: "…", note: "" };
  if (reply.ok) return { value: reply.currency === "USD" ? balanceMoney(reply.balance) : `${reply.balance} ${reply.currency}`, note: "" };
  if (reply.code === "NETWORK") return { value: "—", note: "The API could not be reached." };
  if (reply.code === "UNAUTHORIZED") return { value: "—", note: source === "config" ? "The API refused the key in config.json." : "The API refused the key." };
  return { value: "—", note: `The balance could not be read (${reply.code}).` };
}
