// @safeconduct/playwright: start Chromium with the SafeConduct extension from
// Playwright, and wait for a solve. No dependencies: you pass in Playwright's
// `chromium`.

import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The extension's settings, as in its config.json. All optional: what you leave out
 * is not set, and the popup's Settings may choose it. What you set here always wins.
 */
export interface Settings {
  apiBase?: string;
  dashboardBase?: string;
  enabled?: boolean;
  types?: string[];
  policy?: "balanced" | "cheapest" | "fastest" | null;
  providers?: string[];
  fallback?: boolean;
  proxy?: string | null;
  skipSites?: string[];
  onlySites?: string[];
  retries?: number;
  delayMs?: number;
  /** The note in the page's corner while a captcha is solved; default true. */
  notice?: boolean;
}

export interface SafeConductOptions extends Settings {
  /** Your SafeConduct API key; default: the SAFECONDUCT_API_KEY environment variable. */
  apiKey?: string;
  /** The built (unpacked) extension; default: SAFECONDUCT_EXTENSION_PATH, else this repository's dist/. */
  extensionPath?: string;
  /** Default true. */
  headless?: boolean;
  /** The browser profile's folder; default: a new temporary one, removed when the browser closes. */
  userDataDir?: string;
  /** More launch options, passed through. */
  launchOptions?: Record<string, unknown>;
}

/** What a solve reports: the detail of the extension's events. */
export interface SolveDetail {
  type: string;
  taskId: string | null;
  provider: string | null;
  cost: string | null;
  ms: number | null;
  error: { code: string; message: string } | null;
}

/** waitForSolved rejects with this when the solve failed. */
export class SolveFailedError extends Error {
  code: string;
  detail: SolveDetail;
  constructor(detail: SolveDetail) {
    super(`the captcha was not solved: ${detail.error?.code ?? "unknown"}${detail.error?.message ? ` (${detail.error.message})` : ""}`);
    this.name = "SolveFailedError";
    this.code = detail.error?.code ?? "UNKNOWN";
    this.detail = detail;
  }
}

const SETTINGS = ["apiBase", "dashboardBase", "enabled", "types", "policy", "providers", "fallback", "proxy", "skipSites", "onlySites", "retries", "delayMs", "notice"] as const;

/**
 * Copies the built extension to a new temporary folder and writes your settings
 * into its config.json. Returns the folder; remove it when the browser is closed
 * (it holds the API key).
 */
export function prepareExtension(options: SafeConductOptions = {}): string {
  const source = resolve(
    options.extensionPath ??
      process.env["SAFECONDUCT_EXTENSION_PATH"] ??
      join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "dist"),
  );
  if (!existsSync(join(source, "manifest.json"))) {
    throw new Error(`no built extension at ${source}: build it, or pass extensionPath (the unpacked release zip)`);
  }
  const apiKey = options.apiKey ?? process.env["SAFECONDUCT_API_KEY"];
  if (!apiKey) throw new Error("no API key: pass apiKey or set SAFECONDUCT_API_KEY");

  const dir = mkdtempSync(join(tmpdir(), "safeconduct-extension-"));
  cpSync(source, dir, { recursive: true });
  const file = join(dir, "config.json");
  const config: Record<string, unknown> = { ...JSON.parse(readFileSync(file, "utf8")), apiKey };
  for (const name of SETTINGS) if (options[name] !== undefined) config[name] = options[name];
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
  chmodSync(file, 0o600);
  return dir;
}

const remove = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });

/** Runs in the page: the finished solve as JSON text, or false while there is none. */
function finishedSolve(): string | false {
  const html = document.documentElement;
  const state = html.getAttribute("data-safeconduct");
  if (state !== "solved" && state !== "failed") return false;
  return JSON.stringify({ state, detail: JSON.parse(html.getAttribute("data-safeconduct-detail") ?? "null") });
}

function outcome(json: unknown): SolveDetail {
  const { state, detail } = JSON.parse(String(json)) as { state: string; detail: SolveDetail };
  if (state === "failed") throw new SolveFailedError(detail);
  return detail;
}

interface ContextLike {
  on(event: "close", listener: () => void): unknown;
}
interface ChromiumLike<C> {
  launchPersistentContext(userDataDir: string, options?: any): Promise<C>; // eslint-disable-line @typescript-eslint/no-explicit-any
}
interface PageLike {
  waitForFunction(fn: () => string | false, arg?: undefined, options?: { timeout?: number }): Promise<{ jsonValue(): Promise<unknown> }>;
}

/**
 * Starts Chromium with the extension loaded and your settings in its config.json,
 * and returns the browser context (an extension needs a persistent one).
 *
 *     const context = await launchWithSafeConduct(chromium, { apiKey: "sy_live_..." });
 *
 * It uses Playwright's bundled Chromium (`channel: "chromium"`), where extensions
 * also work headless. Google Chrome itself no longer loads extensions from the
 * command line.
 */
export async function launchWithSafeConduct<C extends ContextLike>(chromium: ChromiumLike<C>, options: SafeConductOptions = {}): Promise<C> {
  const extension = prepareExtension(options);
  const profile = options.userDataDir ?? mkdtempSync(join(tmpdir(), "safeconduct-profile-"));
  const cleanUp = () => {
    remove(extension);
    if (!options.userDataDir) remove(profile);
  };
  const extra = options.launchOptions ?? {};
  try {
    const context = await chromium.launchPersistentContext(profile, {
      channel: "chromium",
      ...extra,
      headless: options.headless ?? true,
      args: [...((extra["args"] as string[] | undefined) ?? []), `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
    context.on("close", cleanUp);
    return context;
  } catch (err) {
    cleanUp();
    throw err;
  }
}

/**
 * Waits until the captcha on the page is solved and resolves with the solve's
 * details ({ type, taskId, provider, cost, ms, error }). Rejects with a
 * SolveFailedError when the solve failed, and with Playwright's timeout error
 * when nothing finished in time (default 120 seconds). A page that is already
 * solved resolves at once.
 */
export async function waitForSolved(page: PageLike, options: { timeout?: number } = {}): Promise<SolveDetail> {
  const handle = await page.waitForFunction(finishedSolve, undefined, { timeout: options.timeout ?? 120_000 });
  return outcome(await handle.jsonValue());
}
