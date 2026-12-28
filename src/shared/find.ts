// The sitekey finder: which captchas a page has and with which parameters, for a
// person who wants to call the API themselves. Nothing here solves anything. A
// frame's content script collects what points at a captcha (what the page hook saw
// the site do, the markup, the vendors' frames and scripts) and answers the popup
// with one entry per captcha. Pure functions, shared by the content script and the
// popup.

import {
  classifyWidget,
  parseCaptchaFrameUrl,
  RECAPTCHA_HOSTS,
  sitekeyKind,
  taskType,
  type Kind,
  type WidgetParams,
} from "./detect.ts";

/** The popup connects to a tab under this name; every frame's content script answers once. */
export const FIND_PORT = "find";

/** One thing that points at a captcha. */
export interface Evidence {
  p: WidgetParams;
  /** The page was seen running it: an execute() call the page hook reported. */
  ran?: boolean;
  /** Only the sitekey's text, somewhere in the page's code: no widget was seen with it. */
  text?: boolean;
}

/** A captcha on a page, as the popup lists it. */
export interface FoundCaptcha {
  /** What the API needs to know of the widget; nothing that only the solving in the page uses. */
  p: WidgetParams;
  /** The address of the page, or of the frame, the captcha is on: the API's websiteURL. */
  pageUrl: string;
  /** reCAPTCHA v2 invisible by everything seen, but a v3 key looks the same until the page runs its check. */
  maybeV3?: true;
  /**
   * The sitekey stands in the page's code and no widget with it is on the page (yet).
   * Turnstile has one type, so that is known; which reCAPTCHA it is, is not: `p` then
   * says v2 only to have a type, and the popup names no version.
   */
  fromCode?: true;
  /** A Turnstile that is Cloudflare's own check in front of the site, not a captcha of the site's page. */
  wall?: true;
}

/**
 * reCAPTCHA's loader script names a v3 sitekey in its address: api.js?render=<sitekey>.
 * Null for any other address, and for render=explicit or a text that is no sitekey.
 */
export function paramsFromScriptUrl(src: string): WidgetParams | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !RECAPTCHA_HOSTS.includes(url.hostname)) return null;
  const m = /^\/recaptcha\/(api|enterprise)\.js$/.exec(url.pathname);
  const sitekey = (url.searchParams.get("render") ?? "").trim();
  if (!m || sitekeyKind(sitekey) !== "recaptcha") return null;
  return { kind: "recaptcha", sitekey, version: "v3", enterprise: m[1] === "enterprise", invisible: true };
}

/** Any address a page loaded: a widget's frame, or the v3 loader. */
export const paramsFromUrl = (url: string): WidgetParams | null => parseCaptchaFrameUrl(url) ?? paramsFromScriptUrl(url);

// A sitekey as it stands in text, not part of a longer word. reCAPTCHA: 40 characters
// from 6L. Turnstile: Cloudflare's 0x4AAAAAA and the rest. hCaptcha's is a plain UUID,
// which every page has some of, so those are not looked for.
const KEYS_IN_TEXT = /(?<![0-9A-Za-z_-])(?:6L[0-9A-Za-z_-]{38}|0x4AAAAAA[0-9A-Za-z_-]{10,24})(?![0-9A-Za-z_-])/g;
const MAX_KEYS_IN_TEXT = 10;

/**
 * The sitekeys written in a page's code: in an inline script, in the page's settings,
 * in a meta tag. A page that shows its captcha only when it is needed (on the login,
 * say) often carries the sitekey like this from the start. Each once, in the order
 * they stand, ten at most.
 */
export function keysInText(text: string): Evidence[] {
  const keys = new Set<string>();
  for (const m of text.matchAll(KEYS_IN_TEXT)) {
    if (sitekeyKind(m[0])) keys.add(m[0]);
    if (keys.size === MAX_KEYS_IN_TEXT) break;
  }
  return Array.from(keys, (sitekey) => ({ p: { kind: sitekeyKind(sitekey)!, sitekey }, text: true }));
}

/**
 * Is this Cloudflare's own check in front of a site ("Just a moment...")? Known by
 * the script that runs it, among the addresses the page loaded. Its Turnstile is not
 * a captcha of the site's page.
 */
export function isChallengePage(urls: string[]): boolean {
  return urls.some((url) => {
    try {
      return /^\/cdn-cgi\/challenge-platform\/.+\/orchestrate\/chl_page\//.test(new URL(url).pathname);
    } catch {
      return false;
    }
  });
}

const first = <T>(values: Array<T | undefined>): T | undefined => values.find((v) => v !== undefined);
const defined = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/**
 * One entry per captcha from everything that points at it, the most exact first.
 * The sitekey says whose captcha it is (classifyWidget) and a text that cannot be a
 * sitekey is dropped. For one sitekey: reCAPTCHA is v3, or Enterprise, when anything
 * says so; every other field is the first one given. A sitekey that only stands in
 * the page's code (keysInText) is listed as that, unless a widget has it too.
 */
export function mergeEvidence(evidence: Evidence[], pageUrl: string): FoundCaptcha[] {
  const groups = new Map<string, Array<{ p: WidgetParams; ran: boolean; text: boolean }>>();
  for (const e of evidence) {
    const p = classifyWidget(e.p);
    if (!p) continue;
    const key = `${p.kind}|${p.sitekey}`;
    groups.set(key, [...(groups.get(key) ?? []), { p, ran: e.ran === true, text: e.text === true }]);
  }
  return Array.from(groups.values(), (all): FoundCaptcha => {
    const group = all.filter((g) => !g.text);
    if (!group.length) {
      const { kind, sitekey } = all[0]!.p;
      const p: WidgetParams = kind === "recaptcha" ? { kind, sitekey, version: "v2", enterprise: false, invisible: false } : { kind, sitekey };
      return { p, pageUrl, fromCode: true };
    }
    const ps = group.map((g) => g.p);
    const { kind, sitekey } = ps[0]!;
    const invisible = first(ps.map((p) => p.invisible));
    if (kind !== "recaptcha") {
      const turnstile = kind === "turnstile";
      const p = defined<WidgetParams>({
        kind,
        sitekey,
        invisible,
        action: turnstile ? first(ps.map((p) => p.action)) : undefined,
        cdata: turnstile ? first(ps.map((p) => p.cdata)) : undefined,
      });
      return { p, pageUrl };
    }
    const v3 = ps.some((p) => p.version === "v3");
    const enterprise = ps.some((p) => p.enterprise === true);
    const p = defined<WidgetParams>({
      kind,
      sitekey,
      version: v3 ? "v3" : "v2",
      enterprise,
      invisible: v3 ? true : (invisible ?? false),
      action: v3 ? first(ps.map((p) => p.action)) : undefined,
      s: enterprise && !v3 ? first(ps.map((p) => p.s)) : undefined,
    });
    const unsure = !v3 && p.invisible === true && !group.some((g) => g.ran);
    return unsure ? { p, pageUrl, maybeV3: true } : { p, pageUrl };
  });
}

const sameKey = (c: FoundCaptcha): string => [taskType(c.p), c.p.sitekey, c.pageUrl].join("|");

/** The frames' answers as one list: a captcha on a page once, in the order it came. */
export function sameOnce(list: FoundCaptcha[]): FoundCaptcha[] {
  const seen = new Set<string>();
  return list.filter((c) => (seen.has(sameKey(c)) ? false : (seen.add(sameKey(c)), true)));
}

const MAX_FOUND = 20;
const MAX_TEXT = 200;
const MAX_URL = 2000;
const KINDS: Kind[] = ["recaptcha", "hcaptcha", "turnstile"];

/**
 * What a frame answered, read as data and not trusted: a list of captchas, each
 * rebuilt from the fields known here, with a sitekey that can be one, texts cut to
 * a length, and at most twenty of them. Anything else is left out.
 */
export function cleanFound(answer: unknown): FoundCaptcha[] {
  if (!Array.isArray(answer)) return [];
  const short = (v: unknown): string | undefined => (typeof v === "string" && v ? v.slice(0, MAX_TEXT) : undefined);
  const out: FoundCaptcha[] = [];
  for (const item of answer as Array<{ p?: Record<string, unknown>; pageUrl?: unknown; maybeV3?: unknown; fromCode?: unknown; wall?: unknown } | null>) {
    const raw = item?.p;
    if (!raw || typeof raw !== "object" || typeof item.pageUrl !== "string" || !item.pageUrl) continue;
    if (typeof raw["sitekey"] !== "string" || !KINDS.includes(raw["kind"] as Kind)) continue;
    const [merged] = mergeEvidence(
      [
        {
          p: defined<WidgetParams>({
            kind: raw["kind"] as Kind,
            sitekey: raw["sitekey"].slice(0, MAX_TEXT),
            version: raw["version"] === "v3" ? "v3" : raw["version"] === "v2" ? "v2" : undefined,
            enterprise: raw["enterprise"] === true ? true : undefined,
            invisible: typeof raw["invisible"] === "boolean" ? raw["invisible"] : undefined,
            action: short(raw["action"]),
            cdata: short(raw["cdata"]),
            s: short(raw["s"]),
          }),
          // Whether it may be v3 is the frame's to say: it saw the page, or did not.
          ran: item.maybeV3 !== true,
          text: item.fromCode === true,
        },
      ],
      item.pageUrl.slice(0, MAX_URL),
    );
    if (merged && item.wall === true && merged.p.kind === "turnstile") merged.wall = true;
    if (merged) out.push(merged);
    if (out.length === MAX_FOUND) break;
  }
  return out;
}
