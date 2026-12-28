// The messages between the extension's parts, and the public signal's shape.

import type { CaptchaType, KeySource, PageSettings, Policy } from "./config.ts";
import type { Kind, WidgetParams } from "./detect.ts";
import type { Names } from "./providers.ts";
import type { Late, TabStatus, Tried } from "./view.ts";

/** The `detail` of the safeconduct:* events, also in the data-safeconduct-detail attribute. */
export interface SolveDetail {
  type: CaptchaType;
  taskId: string | null;
  provider: string | null;
  /** US dollars, as the API's decimal string. */
  cost: string | null;
  /** From the solve request to the token (or the failure). */
  ms: number | null;
  error: { code: string; message: string } | null;
}

export type SignalState = "detected" | "solving" | "solved" | "failed";

/** One line of the popup's list. */
export interface HistoryEntry {
  at: number;
  type: CaptchaType;
  site: string;
  provider: string | null;
  cost: string | null;
  ms: number;
  status: "solved" | "failed";
  taskId: string | null;
  error: string | null;
  /** See TabStatus: the task's end was not seen. */
  open?: boolean;
  tried?: Tried[];
  late?: Late | null;
}

// Content script to background worker (chrome.runtime.sendMessage).
export interface HelloRequest {
  t: "hello";
  frameUrl: string;
}
export interface HelloReply {
  /** May captchas be solved in this frame? */
  active: boolean;
  /** The switch is off: do nothing at all on the page. */
  off: boolean;
  settings: PageSettings;
  /** The solvers' names as far as they are known, for the note (top frame only). Public, like the list they come from. */
  names?: Names;
}
/** Every change of a captcha's state, from the frame that has it: for the popup, the toolbar and the top page's signal. */
export interface SignalMessage {
  t: "signal";
  state: SignalState;
  detail: SolveDetail;
}
/** Background worker to every content script: Settings changed; solve by these from now on. */
export interface SettingsMessage {
  t: "settings";
  settings: PageSettings;
}
/** A captcha was found whose type is switched off: nothing is sent; the popup says so. */
export interface SkippedMessage {
  t: "skipped";
  type: CaptchaType;
}
/** Background worker to every content script: the switch was turned off, stop now. */
export interface OffMessage {
  t: "off";
}

// Content script to background worker, on a port named "solve".
export const SOLVE_PORT = "solve";
export interface SolveRequest {
  params: WidgetParams;
  pageUrl: string;
  userAgent: string;
}
export type SolveReply =
  | { ok: true; token: string; respKey?: string; detail: SolveDetail }
  | { ok: false; detail: SolveDetail };
/** On the solve port, before the reply: the task exists, here is its id (one per task, when a failed one is tried again). */
export interface TaskMade {
  t: "task";
  taskId: string;
}

// Popup to background worker.
export type PopupRequest =
  /** `tabId`: the tab the popup is about. */
  | { t: "popup:state"; tabId: number | null }
  | { t: "popup:balance" }
  | { t: "popup:enable"; enabled: boolean }
  /** "Connect your account": open the connect page in a new tab. */
  | { t: "popup:connect" }
  /** "Open the tab again". */
  | { t: "popup:reopen" }
  /** Forget the connected key in this browser. */
  | { t: "popup:disconnect" }
  /** Ask the API once how these tasks ended: their end was not seen. */
  | { t: "popup:recheck"; taskIds: string[] }
  /** Settings: a policy (null: the key's own) or the captcha types to solve. */
  | { t: "popup:choose"; policy?: Policy | null; types?: CaptchaType[] }
  /** Settings: "Back to defaults". */
  | { t: "popup:reset" };
/** What Settings shows: what is in force, what config.json locks, whether anything was chosen. */
export interface SettingsState {
  /** The policy chosen or set; null: the key's own. */
  policy: Policy | null;
  types: CaptchaType[];
  locked: { policy: boolean; types: boolean };
  /** Settings changed something (the gear's dot, "Back to defaults"). */
  changed: boolean;
}
/** What the popup is told. Never the key. */
export interface PopupState {
  enabled: boolean;
  keySource: KeySource;
  /** The connected key's name. */
  keyName: string | null;
  /** The connected key's id in the account, for the link to its tasks. */
  keyId: string | null;
  /** The connected key was refused by the API and forgotten. */
  gone: boolean;
  /** A connect was started and is not finished. */
  pending: boolean;
  dashboardBase: string;
  tab: { host: string; status: TabStatus | null };
  history: HistoryEntry[];
  /** The solvers' names by id, as far as they are known. */
  providers: Names;
  /** What the key in use spent today (UTC) in this browser, in millionths of a dollar. */
  spentMicros: number;
  settings: SettingsState;
}
/** `policy`: the key's own policy as the API names it, when it does (from 0.3's API). */
export type BalanceReply = { ok: true; balance: string; currency: string; policy?: string | null } | { ok: false; code: string; message: string };

// Page hook and content script. They share a page but not a JavaScript world, so
// they talk through DOM events: JSON text in CustomEvent.detail, on event names
// built from a random value the content script makes for each document.
export const INIT_EVENT = "safeconduct-init";
export const READY_EVENT = "safeconduct-hook-ready";
export const toHookEvent = (nonce: string) => `sc-${nonce}-h`;
export const toContentEvent = (nonce: string) => `sc-${nonce}-c`;

export type HookToContent =
  /** The hook is listening. */
  | { t: "linked" }
  /** The site called render(); the event's target is the container. */
  | { t: "render"; hid: number; p: WidgetParams }
  /** The site called execute() and waits for a token. */
  | { t: "execute"; rid: number; hid?: number; p: WidgetParams }
  /** The site called reset(), on an API object known under these vendors' names. */
  | { t: "reset"; hid?: number; kinds: Kind[] }
  /** This is Cloudflare's own check in front of the site: the hook has stepped aside. */
  | { t: "wall" };

export type ContentToHook =
  /** A token: remember it, answer the waiting execute() calls, call the site's callback. */
  | { t: "apply"; hid?: number; rids: number[]; kind: Kind; token: string; respKey?: string; callbackName?: string; quiet?: boolean }
  /** No token for this execute(): let the vendor's own execute() run. */
  | { t: "refuse"; rid: number }
  /** Dispatch the public event in the page's world. */
  | { t: "event"; name: SignalState; detail: SolveDetail }
  /** Nothing is solved in this frame: put the page back as it was and do nothing more. */
  | { t: "retire" };
