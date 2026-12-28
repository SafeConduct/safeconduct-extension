// Connecting the browser to an account. "Connect your account" opens a page on the
// SafeConduct site; there the user signs in and creates a key for this browser, and
// the page hands the key to the extension with two messages
// (chrome.runtime.sendMessage from the page, onMessageExternal here):
//
//   { type: "safeconduct:ping", v: 1, state }
//       -> { ok: true, name, version }  |  { ok: false, error: "STATE_MISMATCH" }
//   { type: "safeconduct:connect", v: 1, state, apiKey, key: { id, name } }
//       -> { ok: true }  |  { ok: false, error: "STATE_MISMATCH" | "BAD_MESSAGE" }
//
// `state` is a random value the extension made when the button was pressed and put
// into the page's address: only the page this browser opened knows it, it is good
// for 30 minutes and for one connect. Pure functions, no browser API.

import type { Connection } from "./config.ts";

export const EXTENSION_NAME = "SafeConduct Captcha Solver";
export const PROTOCOL_VERSION = 1;
export const PENDING_TTL_MS = 30 * 60_000;
const MAX_KEY_LENGTH = 512;
const MAX_NAME_LENGTH = 200;

/** A connect that was started and not finished yet. */
export interface Pending {
  state: string;
  startedAt: number;
  /** The tab that was opened for it. */
  tabId?: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isState = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{32}$/.test(v);

/** 32 hex characters from 16 random bytes; `fill` is crypto.getRandomValues. */
export function newState(fill: (bytes: Uint8Array) => Uint8Array): string {
  return Array.from(fill(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The started connect as it was saved, or null when there is none or its 30 minutes are over. */
export function parsePending(v: unknown, now: number): Pending | null {
  if (!isRecord(v) || !isState(v["state"]) || typeof v["startedAt"] !== "number") return null;
  const age = now - v["startedAt"];
  // A little slack for a clock that was set back, not more.
  if (age >= PENDING_TTL_MS || age < -60_000) return null;
  const pending: Pending = { state: v["state"], startedAt: v["startedAt"] };
  if (typeof v["tabId"] === "number") pending.tabId = v["tabId"];
  return pending;
}

/**
 * The page "Connect your account" opens. `lastKeyId`: the id (never the secret) of the key
 * this browser had before it was disconnected, so the site can offer that key again
 * instead of making another. The site treats it as a hint and checks it against the account.
 */
export function connectUrl(dashboardBase: string, extensionId: string, state: string, name: string, lastKeyId?: string | null): string {
  const query = new URLSearchParams({ ext: extensionId, state, name, v: String(PROTOCOL_VERSION) });
  if (typeof lastKeyId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(lastKeyId)) query.set("key", lastKeyId);
  return `${dashboardBase}/connect/extension?${query}`;
}

/** The match pattern for the dashboard's pages, as the manifest's externally_connectable wants it. */
export function externalMatch(dashboardBase: string): string {
  return `${new URL(dashboardBase).origin}/*`;
}

const BRANDS: Array<[RegExp, string]> = [
  [/edge/i, "Edge"],
  [/opera/i, "Opera"],
  [/brave/i, "Brave"],
  [/vivaldi/i, "Vivaldi"],
  [/google chrome/i, "Chrome"],
  [/chromium/i, "Chromium"],
];
const UA_BROWSERS: Array<[RegExp, string]> = [
  [/\bEdg\//, "Edge"],
  [/\bOPR\//, "Opera"],
  [/\bFirefox\//, "Firefox"],
  [/\bChrome\//, "Chrome"],
];
const UA_PLATFORMS: Array<[RegExp, string]> = [
  [/Android/, "Android"],
  [/CrOS/, "ChromeOS"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/Linux/, "Linux"],
];

/**
 * A name for this browser's key, like "Chrome on macOS": from the browser's own
 * description of itself (navigator.userAgentData) where there is one, else from the
 * user agent. The user can change it on the page.
 */
export function suggestedName(data: { brands?: ReadonlyArray<{ brand: string }>; platform?: string } | undefined, userAgent: string): string {
  const first = (table: Array<[RegExp, string]>, text: string) => table.find(([re]) => re.test(text))?.[1];
  // The brand list holds a decoy ("Not?A_Brand") and usually "Chromium" beside the real name: the table's order picks.
  const brands = (data?.brands ?? []).map((b) => b.brand);
  const browser = BRANDS.find(([re]) => brands.some((b) => re.test(b)))?.[1] ?? first(UA_BROWSERS, userAgent);
  const named = data?.platform?.trim();
  const platform = named ? (/chrom(e|ium) ?os/i.test(named) ? "ChromeOS" : named) : first(UA_PLATFORMS, userAgent);
  if (!browser) return "Browser extension";
  return platform ? `${browser} on ${platform}` : browser;
}

export interface ExternalContext {
  /** The settings' dashboardBase: the only origin that gets an answer. */
  dashboardBase: string;
  /** The started connect, already checked for its age (parsePending). */
  pending: Pending | null;
  now: number;
  /** The extension's version, for the ping's answer. */
  version: string;
  /** The address of the page that sent the message, as the browser gives it. */
  page?: string;
}

export type ExternalReply =
  | { ok: true; name: string; version: string; closes: true }
  | { ok: true }
  | { ok: false; error: "STATE_MISMATCH" | "BAD_MESSAGE" };

const refuse = (error: "STATE_MISMATCH" | "BAD_MESSAGE"): { reply: ExternalReply } => ({ reply: { ok: false, error } });

/** Whether `page` is the site's connect page (the page connectUrl opens), whatever its query. */
function isConnectPage(page: string | undefined, dashboardBase: string): boolean {
  if (!page) return false;
  try {
    const at = new URL(page), base = new URL(dashboardBase);
    return at.origin === base.origin && at.pathname === `${base.pathname.replace(/\/$/, "")}/connect/extension`;
  } catch {
    return false;
  }
}

/**
 * What to answer a message from a web page, and what to keep. `reply: null` means
 * say nothing: the sender is not the dashboard. With `connection` set, the caller
 * saves it and forgets the started connect, so its state cannot be used again.
 * No answer ever holds the key.
 *
 * `closeTab`: the connect page is done and asks for its tab to be closed, which the
 * caller does for the tab the message came from and no other. A page cannot close a
 * tab it did not open once the tab has been elsewhere (a sign-in), and the extension
 * opened this one. It needs no state (the connect is over by then, its state used up)
 * and is taken only from the connect page itself.
 */
export function answerExternal(message: unknown, senderOrigin: string | undefined, ctx: ExternalContext): { reply: ExternalReply | null; connection?: Connection; closeTab?: true } {
  if (!senderOrigin || senderOrigin !== new URL(ctx.dashboardBase).origin) return { reply: null };
  if (isRecord(message) && message["type"] === "safeconduct:close") {
    if (message["v"] !== PROTOCOL_VERSION || !isConnectPage(ctx.page, ctx.dashboardBase)) return refuse("BAD_MESSAGE");
    return { reply: { ok: true }, closeTab: true };
  }
  if (!isRecord(message) || message["v"] !== PROTOCOL_VERSION || typeof message["state"] !== "string") return refuse("BAD_MESSAGE");
  const pending = ctx.pending && ctx.now - ctx.pending.startedAt < PENDING_TTL_MS ? ctx.pending : null;
  const stateMatches = pending !== null && message["state"] === pending.state;

  if (message["type"] === "safeconduct:ping") {
    // closes: this version takes "safeconduct:close", so the page can offer the button.
    return stateMatches ? { reply: { ok: true, name: EXTENSION_NAME, version: ctx.version, closes: true } } : refuse("STATE_MISMATCH");
  }
  if (message["type"] === "safeconduct:connect") {
    const { apiKey, key } = message;
    if (typeof apiKey !== "string" || !apiKey || apiKey.length > MAX_KEY_LENGTH || /\s/.test(apiKey)) return refuse("BAD_MESSAGE");
    if (!isRecord(key) || typeof key["id"] !== "string" || typeof key["name"] !== "string") return refuse("BAD_MESSAGE");
    const keyName = key["name"].trim();
    if (!keyName || keyName.length > MAX_NAME_LENGTH || key["id"].length > MAX_NAME_LENGTH) return refuse("BAD_MESSAGE");
    if (!stateMatches) return refuse("STATE_MISMATCH");
    return { reply: { ok: true }, connection: { apiKey, keyId: key["id"], keyName, connectedAt: ctx.now } };
  }
  return refuse("BAD_MESSAGE");
}
