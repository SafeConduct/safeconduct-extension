// Reading a captcha widget's parameters from where a page shows them: the widget
// frame's URL, the container's data attributes, or the options of a render() call.
// Pure functions, shared by the page hook and the content script.

import type { CaptchaType } from "./config.ts";

export type Kind = "recaptcha" | "hcaptcha" | "turnstile";

export interface WidgetParams {
  kind: Kind;
  sitekey: string;
  /** reCAPTCHA only. */
  version?: "v2" | "v3";
  /** reCAPTCHA only: loaded from enterprise.js or rendered through grecaptcha.enterprise. */
  enterprise?: boolean;
  /** Nothing to click: the site starts the check itself with execute(). */
  invisible?: boolean;
  /** reCAPTCHA v3 or Turnstile action. */
  action?: string;
  /** Turnstile cData. */
  cdata?: string;
  /** The name of the site's callback (data-callback, or a string passed to render). */
  callbackName?: string;
  /** Turnstile: the name of the form field, when it is not cf-turnstile-response. */
  fieldName?: string;
  /** reCAPTCHA Enterprise: the data-s value. */
  s?: string;
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Leaves out the fields that are undefined, so equal widgets compare equal. */
function compact(p: WidgetParams): WidgetParams {
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) as unknown as WidgetParams;
}

export const RECAPTCHA_HOSTS = ["www.google.com", "google.com", "www.recaptcha.net", "recaptcha.net"];

// What each vendor's sitekeys look like. The three shapes cannot be mistaken for one another.
const SITEKEY_SHAPES: Array<[Kind, RegExp]> = [
  // 40 characters starting with 6L
  ["recaptcha", /^6L[0-9A-Za-z_-]{38}$/],
  // a UUID
  ["hcaptcha", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  // 0x4AAAAAAA..., and the test keys that start with 1x, 2x and 3x
  ["turnstile", /^[0-3]x[0-9A-Za-z_-]{14,40}$/],
];

/** The vendor a sitekey belongs to, by its shape; null for text that is no vendor's sitekey. */
export function sitekeyKind(sitekey: string): Kind | null {
  const key = sitekey.trim();
  return SITEKEY_SHAPES.find(([, shape]) => shape.test(key))?.[0] ?? null;
}

/** The failure reported for a sitekey that cannot be one. Nothing is sent to the API for it. */
export const INVALID_SITEKEY = {
  code: "INVALID_SITEKEY",
  message:
    "the page's sitekey is not a reCAPTCHA, hCaptcha or Turnstile sitekey (a template nobody filled in, or a placeholder?); nothing was sent to the API",
} as const;

/**
 * Settles which vendor a widget is. Markup and API names do not prove it: hCaptcha
 * has a reCAPTCHA compatibility mode in which it renders class="g-recaptcha"
 * elements and answers to the name `grecaptcha`. The sitekey does: its shape
 * decides, and a widget found under another vendor's name is moved to its own,
 * keeping only what means the same there. Null when the sitekey cannot be one.
 */
export function classifyWidget(p: WidgetParams): WidgetParams | null {
  const sitekey = p.sitekey.trim();
  const kind = sitekeyKind(sitekey);
  if (!kind) return null;
  if (kind === p.kind) return sitekey === p.sitekey ? p : { ...p, sitekey };
  return compact({
    kind,
    sitekey,
    ...(kind === "recaptcha" ? { version: "v2" as const, enterprise: false } : {}),
    invisible: p.invisible,
    callbackName: p.callbackName,
  });
}

/** The widget a captcha frame belongs to, from the frame's address; null for any other frame. */
export function parseCaptchaFrameUrl(src: string): WidgetParams | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;

  if (RECAPTCHA_HOSTS.includes(url.hostname)) {
    const m = /^\/recaptcha\/(api2|enterprise)\/anchor$/.exec(url.pathname);
    const sitekey = text(url.searchParams.get("k"));
    if (!m || !sitekey) return null;
    return {
      kind: "recaptcha",
      sitekey,
      version: "v2",
      enterprise: m[1] === "enterprise",
      invisible: url.searchParams.get("size") === "invisible",
    };
  }

  if (url.hostname === "hcaptcha.com" || url.hostname.endsWith(".hcaptcha.com")) {
    const q = new URLSearchParams(url.hash.replace(/^#/, ""));
    const sitekey = text(q.get("sitekey"));
    if (!url.pathname.endsWith("/hcaptcha.html") || q.get("frame") !== "checkbox" || !sitekey) return null;
    return { kind: "hcaptcha", sitekey, invisible: q.get("size") === "invisible" };
  }

  if (url.hostname === "challenges.cloudflare.com") {
    const parts = url.pathname.split("/");
    const sitekey = parts.find((s) => sitekeyKind(s) === "turnstile");
    if (!parts.includes("turnstile") || !sitekey) return null;
    return { kind: "turnstile", sitekey };
  }
  return null;
}

/**
 * A declarative widget: the container's data attributes, by their `dataset` names
 * (data-sitekey is `sitekey`, data-response-field-name is `responseFieldName`).
 */
export function paramsFromDataset(
  kind: Kind,
  data: Record<string, string | undefined>,
  tagName: string,
  enterprise = false,
): WidgetParams | null {
  const sitekey = text(data["sitekey"]);
  if (!sitekey) return null;
  const callbackName = text(data["callback"]);
  if (kind === "recaptcha") {
    const action = text(data["action"]);
    // On a button the check is bound to the click: invisible v2, or v3 when it names an action.
    const onButton = tagName.toUpperCase() === "BUTTON";
    return compact({
      kind,
      sitekey,
      version: onButton && action ? "v3" : "v2",
      enterprise,
      invisible: onButton || data["size"] === "invisible",
      callbackName,
      action: onButton ? action : undefined,
      s: enterprise ? text(data["s"]) : undefined,
    });
  }
  if (kind === "hcaptcha") {
    return compact({ kind, sitekey, invisible: data["size"] === "invisible", callbackName });
  }
  return compact({
    kind,
    sitekey,
    invisible: data["execution"] === "execute",
    callbackName,
    action: text(data["action"]),
    cdata: text(data["cdata"]),
    fieldName: text(data["responseFieldName"]),
  });
}

/**
 * An explicit render(container, options) call. The vendors' scripts read missing
 * options from the container's data attributes, so those lie underneath. A callback
 * given as a function stays with the caller; only a callback name is kept here.
 */
export function paramsFromRender(
  kind: Kind,
  options: Record<string, unknown> | undefined,
  data: Record<string, string | undefined>,
  enterprise: boolean,
): WidgetParams | null {
  const o = options ?? {};
  const base = paramsFromDataset(kind, { ...data, sitekey: text(o["sitekey"]) ?? data["sitekey"] }, "DIV", enterprise);
  if (!base) return null;
  const size = text(o["size"]);
  const callbackName = text(o["callback"]) ?? (typeof o["callback"] === "function" ? undefined : base.callbackName);
  if (kind === "recaptcha") {
    return compact({ ...base, invisible: size ? size === "invisible" : base.invisible, callbackName, s: enterprise ? (text(o["s"]) ?? base.s) : undefined });
  }
  if (kind === "hcaptcha") {
    return compact({ ...base, invisible: size ? size === "invisible" : base.invisible, callbackName });
  }
  const execution = text(o["execution"]);
  return compact({
    ...base,
    invisible: execution ? execution === "execute" : base.invisible,
    callbackName,
    action: text(o["action"]) ?? base.action,
    cdata: text(o["cData"]) ?? base.cdata,
    fieldName: text(o["response-field-name"]) ?? base.fieldName,
  });
}

/** The API's task type for a widget. */
export function taskType(p: Pick<WidgetParams, "kind" | "version" | "enterprise"> & { sitekey?: string }): CaptchaType {
  if (p.kind === "hcaptcha") return "hcaptcha";
  if (p.kind === "turnstile") return "turnstile";
  const base = p.version === "v3" ? "recaptcha_v3" : "recaptcha_v2";
  return p.enterprise ? `${base}_enterprise` : base;
}

/** True for the address of reCAPTCHA's Enterprise loader script. */
export function isEnterpriseScript(src: string): boolean {
  try {
    const url = new URL(src);
    return RECAPTCHA_HOSTS.includes(url.hostname) && url.pathname === "/recaptcha/enterprise.js";
  } catch {
    return false;
  }
}

/** Equal for one widget found twice (by its element, its frame, or its render call). */
export function widgetKey(p: WidgetParams): string {
  return [taskType(p), p.sitekey, p.action ?? ""].join("|");
}
