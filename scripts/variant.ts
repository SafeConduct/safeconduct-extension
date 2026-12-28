// What a build puts into the extension's manifest and config.json. The release
// build answers one site, https://safeconduct.ai. A development build
// (`make build DASHBOARD=http://localhost:3000`) also lets a dashboard on another
// address talk to the extension and opens that one for "Connect your account";
// with `API=...` it calls another API address too.

import { createHash } from "node:crypto";
import { DEFAULTS, mergeConfig } from "../src/shared/config.ts";
import { externalMatch } from "../src/shared/connect.ts";

type Json = Record<string, unknown>;

/**
 * The extension's id wherever its folder is loaded unpacked. It follows from the
 * public key in the manifest's `key` field; without that field a browser would make
 * an id from the folder's path, another one on every machine. The SafeConduct site
 * hands a key only to ids it knows, so this one must not change: a test compares it
 * with the manifest. (The key pair's private half was never kept; nothing needs it.)
 */
export const EXTENSION_ID = "npohacglpoknbkknfpilckplhickjcbh";

/** The id a browser gives an extension with this `key`: the first 32 hex digits of the SHA-256 of the key's DER bytes, as the letters a to p. */
export function extensionIdOf(key: string): string {
  const hex = createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32);
  return Array.from(hex, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
}

/**
 * The manifest for a browser store's upload: without `key`. A store gives the
 * extension its own key and id; as far as we know (not verified) the Chrome Web
 * Store refuses an upload whose manifest has one.
 */
export function storeManifest(manifest: Json): Json {
  const { key: _key, ...rest } = manifest;
  return rest;
}

/** The site's own pattern: the only one a release build lists. */
export const RELEASE_MATCH = externalMatch(DEFAULTS.dashboardBase);

/** An address given on the command line, checked as the settings check it. */
function address(name: "dashboardBase" | "apiBase", value: string, flag: string): string {
  const { config, warnings } = mergeConfig({ [name]: value });
  if (warnings.length) throw new Error(`${flag}=${value}: ${warnings[0]}`);
  return config[name];
}

export function variant(manifest: Json, config: Json, version: string, options: { dashboard?: string; api?: string } = {}): { manifest: Json; config: Json; development: boolean } {
  const out: { manifest: Json; config: Json; development: boolean } = { manifest: { ...manifest, version }, config: { ...config }, development: false };
  if (options.dashboard) {
    const dashboardBase = address("dashboardBase", options.dashboard, "DASHBOARD");
    out.config["dashboardBase"] = dashboardBase;
    out.manifest["externally_connectable"] = { matches: [...new Set([RELEASE_MATCH, externalMatch(dashboardBase)])] };
  }
  if (options.api) out.config["apiBase"] = address("apiBase", options.api, "API");
  out.development = releaseProblem(out.manifest, out.config) !== null;
  return out;
}

/** Why this build must not be released, or null when it may. */
export function releaseProblem(manifest: Json, config: Json): string | null {
  if (typeof manifest["key"] !== "string") return "the manifest has no key: loaded unpacked, the extension would get another id on every machine";
  if (extensionIdOf(manifest["key"]) !== EXTENSION_ID) return `the manifest's key gives another id than ${EXTENSION_ID}`;
  const matches = (manifest["externally_connectable"] as { matches?: unknown } | undefined)?.matches;
  if (JSON.stringify(matches) !== JSON.stringify([RELEASE_MATCH])) return `the manifest lets other sites than ${RELEASE_MATCH} talk to the extension: a development build`;
  if (config["apiKey"] !== "") return "config.json holds an API key";
  if (config["dashboardBase"] !== DEFAULTS.dashboardBase) return "config.json points at another dashboard: a development build";
  if (config["apiBase"] !== DEFAULTS.apiBase) return "config.json points at another API: a development build";
  return null;
}
