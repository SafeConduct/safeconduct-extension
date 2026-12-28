// Settings: their defaults, how config.json is checked, and what the browser
// profile adds to it (the switch's position, the connected key, and the policy and
// captcha types chosen in the popup). Pure functions, no browser API.

export const CAPTCHA_TYPES = [
  "recaptcha_v2",
  "recaptcha_v2_enterprise",
  "recaptcha_v3",
  "recaptcha_v3_enterprise",
  "hcaptcha",
  "turnstile",
] as const;
export type CaptchaType = (typeof CAPTCHA_TYPES)[number];

export const POLICIES = ["balanced", "cheapest", "fastest"] as const;
export type Policy = (typeof POLICIES)[number];

export interface Config {
  /** The SafeConduct API key. Only the background worker reads it. */
  apiKey: string;
  apiBase: string;
  /** The SafeConduct site: where "Connect your account" opens, and the only origin the extension answers. */
  dashboardBase: string;
  enabled: boolean;
  /** The captcha types to solve. */
  types: CaptchaType[];
  /** How the API ranks providers for these solves; null: the API key's own policy. */
  policy: Policy | null;
  /** Providers to try, in order; empty: the API chooses. */
  providers: string[];
  /** With providers: may the API go on to other providers after them. */
  fallback: boolean;
  /** scheme://user:pass@host:port, sent with every task; null: none. */
  proxy: string | null;
  /** Never solve on these sites. */
  skipSites: string[];
  /** When not empty, solve only on these sites. */
  onlySites: string[];
  /** How many more times a failed solve is tried. */
  retries: number;
  /** Wait this long after a captcha appears before solving it. */
  delayMs: number;
  /** Show a note in the page's corner while a captcha is solved, and when it is done. */
  notice: boolean;
}

export const DEFAULTS: Config = Object.freeze({
  apiKey: "",
  apiBase: "https://api.safeconduct.ai",
  dashboardBase: "https://safeconduct.ai",
  enabled: true,
  types: [...CAPTCHA_TYPES],
  policy: null,
  providers: [],
  fallback: false,
  proxy: null,
  skipSites: [],
  onlySites: [],
  retries: 1,
  delayMs: 0,
  notice: true,
});

export const MAX_RETRIES = 5;
export const MAX_DELAY_MS = 60_000;
export const MAX_PROVIDERS = 10;
const PROXY_SCHEMES = ["http:", "https:", "socks4:", "socks5:"];

/** A checked value, or a reason it was refused. Reasons never repeat the value: it may be a secret. */
type Checked<T> = { ok: true; value: T } | { ok: false; why: string };
const ok = <T>(value: T): Checked<T> => ({ ok: true, value });
const no = (why: string): Checked<never> => ({ ok: false, why });

function stringList(v: unknown, max: number): Checked<string[]> {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return no("must be a list of strings");
  const list = (v as string[]).map((x) => x.trim()).filter(Boolean);
  return list.length > max ? no(`has more than ${max} entries`) : ok(list);
}

function integer(v: unknown, max: number): Checked<number> {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max ? ok(v) : no(`must be a whole number from 0 to ${max}`);
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "[::1]";
}

/** An address of ours: https, or http on this machine; without a trailing slash. */
function baseUrl(v: unknown): Checked<string> {
  if (typeof v !== "string") return no("must be a string");
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return no("is not a URL");
  }
  if (url.username || url.password) return no("must not contain a user name or password");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    return no("must start with https:// (http:// only for this machine)");
  }
  return ok((url.origin + url.pathname).replace(/\/+$/, ""));
}

const checks: { [K in keyof Config]: (v: unknown) => Checked<Config[K]> } = {
  apiKey: (v) => (typeof v === "string" ? ok(v.trim()) : no("must be a string")),
  apiBase: baseUrl,
  dashboardBase: baseUrl,
  enabled: (v) => (typeof v === "boolean" ? ok(v) : no("must be true or false")),
  types: (v) => {
    const list = stringList(v, 100);
    if (!list.ok) return list;
    const unknown = list.value.filter((t) => !(CAPTCHA_TYPES as readonly string[]).includes(t));
    if (unknown.length) return no(`has unknown types: ${unknown.join(", ")}`);
    return ok(list.value as CaptchaType[]);
  },
  policy: (v) => {
    if (v === null || v === "") return ok(null);
    const name = typeof v === "string" ? v.trim().toLowerCase() : "";
    return (POLICIES as readonly string[]).includes(name) ? ok(name as Policy) : no(`must be one of ${POLICIES.join(", ")}, or null`);
  },
  providers: (v) => stringList(v, MAX_PROVIDERS),
  fallback: (v) => (typeof v === "boolean" ? ok(v) : no("must be true or false")),
  proxy: (v) => {
    if (v === null || v === "") return ok(null);
    if (typeof v !== "string") return no("must be a string or null");
    try {
      const url = new URL(v.trim());
      if (PROXY_SCHEMES.includes(url.protocol) && url.hostname && url.port) return ok(v.trim());
    } catch {
      // refused below
    }
    return no("must look like scheme://user:pass@host:port (http, https, socks4 or socks5)");
  },
  skipSites: (v) => stringList(v, 1000),
  onlySites: (v) => stringList(v, 1000),
  retries: (v) => integer(v, MAX_RETRIES),
  delayMs: (v) => integer(v, MAX_DELAY_MS),
  notice: (v) => (typeof v === "boolean" ? ok(v) : no("must be true or false")),
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Merges settings layers over the defaults, the last layer winning field by field.
 * A value that fails its check is left out with a warning, so the earlier value stays.
 */
export function mergeConfig(...layers: unknown[]): { config: Config; warnings: string[] } {
  const config: Record<string, unknown> = { ...DEFAULTS, types: [...DEFAULTS.types] };
  const warnings: string[] = [];
  for (const layer of layers) {
    if (!isRecord(layer)) continue;
    for (const [name, value] of Object.entries(layer)) {
      const check = (checks as Record<string, ((v: unknown) => Checked<unknown>) | undefined>)[name];
      if (!Object.hasOwn(checks, name) || !check) {
        warnings.push(`config: unknown setting "${name}" ignored`);
        continue;
      }
      const result = check(value);
      if (result.ok) config[name] = result.value;
      else warnings.push(`config: "${name}" ${result.why}; ignored`);
    }
  }
  return { config: config as unknown as Config, warnings };
}

/** The key the dashboard handed over when this browser was connected, as it is kept in the profile. */
export interface Connection {
  apiKey: string;
  keyId: string;
  /** The key's name in the account, for the popup. */
  keyName: string;
  connectedAt: number;
}

export function parseConnection(v: unknown): Connection | null {
  if (!isRecord(v)) return null;
  const { apiKey, keyId, keyName, connectedAt } = v;
  if (typeof apiKey !== "string" || !apiKey || typeof keyId !== "string" || typeof keyName !== "string") return null;
  return { apiKey, keyId, keyName, connectedAt: typeof connectedAt === "number" ? connectedAt : 0 };
}

/** Where the key in use comes from: config.json, the connected account, or nowhere. */
export type KeySource = "config" | "connection" | "none";

/**
 * What the popup's Settings chose, as the profile keeps it (`choices`): only what
 * differs from the defaults. A field config.json sets goes over it.
 */
export interface Choices {
  policy?: Policy;
  types?: CaptchaType[];
}

/** The choices the profile keeps, checked; anything else is left out. */
export function parseChoices(v: unknown): Choices {
  if (!isRecord(v)) return {};
  const choices: Choices = {};
  if (v["policy"] !== null && v["policy"] !== undefined) {
    const policy = checks.policy(v["policy"]);
    if (policy.ok && policy.value) choices.policy = policy.value;
  }
  if (v["types"] !== null && v["types"] !== undefined) {
    const types = checks.types(v["types"]);
    if (types.ok) choices.types = types.value;
  }
  return choices;
}

/**
 * A change made in Settings. A policy of null goes back to the key's own; types are
 * kept in the usual order, and all six on is the default, so nothing is kept for it.
 * A value that is not one leaves the choices as they were.
 */
export function applyChoice(choices: Choices, change: { policy?: Policy | null; types?: CaptchaType[] }): Choices {
  const next: Choices = { ...parseChoices(choices) };
  if (change.policy === null) delete next.policy;
  else if (change.policy !== undefined) {
    const policy = checks.policy(change.policy);
    if (policy.ok && policy.value) next.policy = policy.value;
  }
  if (change.types !== undefined) {
    const types = checks.types(change.types);
    if (types.ok) {
      const ordered = CAPTCHA_TYPES.filter((t) => types.value.includes(t));
      if (ordered.length === CAPTCHA_TYPES.length) delete next.types;
      else next.types = ordered;
    }
  }
  return next;
}

export interface Effective {
  config: Config;
  keySource: KeySource;
  /** The connected key's name; null for a key from config.json and for no key. */
  keyName: string | null;
  /** The connected key's id in the account; null for a key from config.json and for no key. */
  keyId: string | null;
  /** What Settings chose, as kept. */
  choices: Choices;
  /** The settings config.json sets: Settings shows them and cannot change them. */
  locked: { policy: boolean; types: boolean };
  warnings: string[];
}

/**
 * The settings in force. Over the defaults, the choices made in the popup's Settings;
 * over those, every field config.json sets (a null is not set): the file always wins.
 * Two things from the browser profile go over the file: the switch's saved position
 * goes over its `enabled`, and the connected key is used when the file has none (a key
 * written into config.json is a script's explicit choice and wins).
 */
export function effectiveConfig(file: unknown, stored: { enabled?: unknown; connection?: unknown; choices?: unknown }): Effective {
  const set = isRecord(file) ? Object.fromEntries(Object.entries(file).filter(([, value]) => value !== null)) : {};
  const choices = parseChoices(stored.choices);
  const { config, warnings } = mergeConfig(choices, set, typeof stored.enabled === "boolean" ? { enabled: stored.enabled } : {});
  const locked = { policy: "policy" in set && checks.policy(set["policy"]).ok, types: "types" in set && checks.types(set["types"]).ok };
  const common = { choices, locked, warnings };
  if (config.apiKey) return { config, keySource: "config", keyName: null, keyId: null, ...common };
  const connection = parseConnection(stored.connection);
  if (!connection) return { config, keySource: "none", keyName: null, keyId: null, ...common };
  return { config: { ...config, apiKey: connection.apiKey }, keySource: "connection", keyName: connection.keyName, keyId: connection.keyId || null, ...common };
}

/** The `routing` object of a task request, or undefined when the settings ask for none. */
export function routingOf(config: Config): { providers?: string[]; fallback?: boolean; policy?: Policy } | undefined {
  const routing: { providers?: string[]; fallback?: boolean; policy?: Policy } = {};
  if (config.providers.length) {
    routing.providers = [...config.providers];
    routing.fallback = config.fallback;
  }
  if (config.policy) routing.policy = config.policy;
  return Object.keys(routing).length ? routing : undefined;
}

/** What a content script is told about the settings. Never the key, the proxy or the API address. */
export interface PageSettings {
  types: CaptchaType[];
  delayMs: number;
  /** Show the note in the page's corner (top frame only). */
  notice: boolean;
}
export function pageSettings(config: Config): PageSettings {
  return { types: [...config.types], delayMs: config.delayMs, notice: config.notice };
}
