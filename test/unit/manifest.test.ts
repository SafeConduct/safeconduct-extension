import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS } from "../../src/shared/config.ts";
import { createPublicKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { EXTENSION_ID, extensionIdOf } from "../../scripts/variant.ts";

const manifest = JSON.parse(readFileSync(new URL("../../src/manifest.json", import.meta.url), "utf8"));
const config = JSON.parse(readFileSync(new URL("../../src/config.json", import.meta.url), "utf8"));

test("the manifest asks for storage and host access, nothing else", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.host_permissions, ["<all_urls>"]);
  assert.equal(manifest.optional_permissions, undefined);
  assert.equal(manifest.web_accessible_resources, undefined);
  assert.equal(manifest.content_security_policy, undefined, "the default policy allows no remote or inline script");
  assert.equal(manifest.update_url, undefined);
});

// The SafeConduct site hands a key only to extension ids it knows, so the unpacked
// extension must have the same id on every machine: the manifest's `key` (a public
// key) fixes it. The id is the first 32 hex digits of the SHA-256 of the key's DER
// bytes, written with the letters a to p.
test("the manifest's key gives the extension its one id, and is a public key only", () => {
  assert.equal(EXTENSION_ID, "npohacglpoknbkknfpilckplhickjcbh");
  assert.equal(extensionIdOf(manifest.key), EXTENSION_ID, "the key in the manifest changed: the id every user has would change with it");
  assert.match(EXTENSION_ID, /^[a-p]{32}$/);
  const der = Buffer.from(manifest.key, "base64");
  assert.equal(der.toString("base64"), manifest.key, "plain base64, no line breaks or PEM lines");
  const key = createPublicKey({ key: der, format: "der", type: "spki" });
  assert.equal(key.type, "public");
  assert.equal(key.asymmetricKeyType, "rsa");
  assert.equal(key.asymmetricKeyDetails?.modulusLength, 2048);
  // The rule itself, on bytes whose id was worked out by other means.
  assert.equal(extensionIdOf(Buffer.from("not a key, just bytes").toString("base64")), "npmjecfpdghgfofilodbhdadimioghng");
});

test("only the SafeConduct site may talk to the extension from the web", () => {
  assert.deepEqual(manifest.externally_connectable, { matches: ["https://safeconduct.ai/*"] });
  assert.equal(manifest.externally_connectable.ids, undefined, "no other extension may");
  assert.equal(manifest.externally_connectable.accepts_tls_channel_id, undefined);
});

test("there is no settings page: config.json is the settings", () => {
  assert.equal(manifest.options_ui, undefined);
  assert.equal(manifest.options_page, undefined);
  for (const file of ["options.html", "options.ts", "pages.css"]) {
    assert.equal(existsSync(new URL(`../../src/${file}`, import.meta.url)), false, file);
  }
  assert.equal(manifest.action.default_popup, "popup.html");
});

test("the page hook runs in the page's world at document_start in every frame; the content script beside it", () => {
  const [hook, content] = manifest.content_scripts;
  assert.equal(manifest.content_scripts.length, 2);
  assert.equal(hook.world, "MAIN");
  assert.deepEqual(hook.js, ["hook.js"]);
  assert.equal(content.world, undefined);
  assert.deepEqual(content.js, ["content.js"]);
  for (const entry of [hook, content]) {
    assert.equal(entry.run_at, "document_start");
    assert.equal(entry.all_frames, true);
    assert.deepEqual(entry.matches, ["<all_urls>"]);
  }
});

test("the shipped config.json has no key and the public addresses, and sets nothing else: Settings in the popup is not locked", () => {
  assert.deepEqual(config, { apiKey: "", apiBase: DEFAULTS.apiBase, dashboardBase: DEFAULTS.dashboardBase });
  assert.equal(config.apiBase, "https://api.safeconduct.ai");
  assert.equal(config.dashboardBase, "https://safeconduct.ai");
});

// The icons are SafeConduct's mark: the small cut on its round tile at 16 and 32 px
// (the toolbar), the dotted mark on its square tile at 48 and 128 px. Each file is a
// PNG of exactly the size the manifest says.
test("the manifest's icons exist at their sizes", () => {
  assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
  assert.deepEqual(manifest.action.default_icon, { "16": manifest.icons["16"], "32": manifest.icons["32"] });
  for (const [size, path] of Object.entries(manifest.icons) as Array<[string, string]>) {
    assert.equal(path, `icons/icon-${size}.png`);
    const png = readFileSync(new URL(`../../src/${path}`, import.meta.url));
    assert.equal(png.subarray(1, 4).toString("latin1"), "PNG", path);
    assert.equal(png.readUInt32BE(16), Number(size), `${path} width`);
    assert.equal(png.readUInt32BE(20), Number(size), `${path} height`);
  }
});

// While the extension is switched off the toolbar shows the same mark on a grey tile.
test("the switched-off toolbar icons exist at their sizes, and differ from the normal ones", () => {
  for (const size of [16, 32]) {
    const off = readFileSync(new URL(`../../src/icons/icon-${size}-off.png`, import.meta.url));
    const on = readFileSync(new URL(`../../src/icons/icon-${size}.png`, import.meta.url));
    assert.equal(off.subarray(1, 4).toString("latin1"), "PNG");
    assert.equal(off.readUInt32BE(16), size);
    assert.equal(off.readUInt32BE(20), size);
    assert.equal(off.equals(on), false);
  }
});

// Chrome's match patterns, as far as the manifest uses them: scheme://host/path with
// "*" for the scheme, "*." before the host, and "*" anywhere in the path (which
// here is the path and the query).
function matches(pattern: string, url: string): boolean {
  const m = /^(\*|https?):\/\/(\*|(?:\*\.)?[^/*]+)(\/.*)$/.exec(pattern);
  if (!m) throw new Error(`not a match pattern: ${pattern}`);
  const [, scheme, host, path] = m as unknown as [string, string, string, string];
  const u = new URL(url);
  if (scheme !== "*" && `${scheme}:` !== u.protocol) return false;
  if (!["http:", "https:"].includes(u.protocol)) return false;
  if (host !== "*") {
    if (host.startsWith("*.")) {
      const base = host.slice(2);
      if (u.hostname !== base && !u.hostname.endsWith(`.${base}`)) return false;
    } else if (u.hostname !== host) return false;
  }
  const re = new RegExp("^" + path.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
  return re.test(u.pathname + u.search);
}

// The vendors' own frames are left alone: the extension has nothing to do inside a
// widget. Pages that only live under the same address are not frames: Google's demo
// page is one, and the extension must work there.
test("only the widgets' own frames are excluded, not Google's demo page", () => {
  const frames = [
    "https://www.google.com/recaptcha/api2/anchor?ar=1&k=6Le-wvkSAAAAAPBMRTvw0Q4Muexq9bi0DJwx_mJ-&co=aHR0cHM6Ly9leGFtcGxlLmNvbTo0NDM.&hl=en&size=normal",
    "https://www.google.com/recaptcha/api2/bframe?hl=en&v=abc&k=6Le-wvkSAAAAAPBMRTvw0Q4Muexq9bi0DJwx_mJ-",
    "https://www.google.com/recaptcha/api2/aframe",
    "https://www.google.com/recaptcha/enterprise/anchor?ar=1&k=6Le-wvkSAAAAAPBMRTvw0Q4Muexq9bi0DJwx_mJ-",
    "https://www.google.com/recaptcha/enterprise/bframe?hl=en",
    "https://www.recaptcha.net/recaptcha/api2/anchor?ar=1&k=6Le-wvkSAAAAAPBMRTvw0Q4Muexq9bi0DJwx_mJ-",
    "https://www.recaptcha.net/recaptcha/api2/bframe?hl=en",
    "https://www.recaptcha.net/recaptcha/enterprise/anchor?ar=1",
    "https://www.recaptcha.net/recaptcha/enterprise/bframe?hl=en",
    "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox",
    "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/abc/0x4AAAAAAA/auto/fbE/new/normal/auto/",
  ];
  const pages = [
    "https://www.google.com/recaptcha/api2/demo",
    "https://www.google.com/recaptcha/api2/demo?invisible=true",
    "https://www.recaptcha.net/recaptcha/api2/demo",
    "https://www.google.com/recaptcha/about/",
    "https://www.google.com/search?q=recaptcha",
    "https://accounts.hcaptcha.com/demo",
    "https://example.com/recaptcha/api2/anchor",
  ];
  for (const entry of manifest.content_scripts) {
    const excluded = (url: string) => (entry.exclude_matches as string[]).some((p) => matches(p, url));
    for (const url of frames) assert.equal(excluded(url), true, `${entry.js}: the frame ${url} must be excluded`);
    for (const url of pages) assert.equal(excluded(url), false, `${entry.js}: the page ${url} must not be excluded`);
  }
  assert.deepEqual(manifest.content_scripts[0].exclude_matches, manifest.content_scripts[1].exclude_matches);
});
