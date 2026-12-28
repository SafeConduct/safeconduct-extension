import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { applyChoice, DEFAULTS, effectiveConfig, mergeConfig, pageSettings, parseChoices, parseConnection, routingOf } from "../../src/shared/config.ts";

test("no layers gives the defaults", () => {
  const { config, warnings } = mergeConfig();
  assert.deepEqual(config, DEFAULTS);
  assert.deepEqual(warnings, []);
  assert.equal(config.apiBase, "https://api.safeconduct.ai");
  assert.equal(config.enabled, true);
  assert.deepEqual(config.types, [
    "recaptcha_v2",
    "recaptcha_v2_enterprise",
    "recaptcha_v3",
    "recaptcha_v3_enterprise",
    "hcaptcha",
    "turnstile",
  ]);
});

test("a later layer overrides an earlier one, field by field", () => {
  const file = { apiKey: "test-key-from-file", policy: "cheapest", retries: 2 };
  const stored = { policy: "fastest", skipSites: ["example.com"] };
  const { config, warnings } = mergeConfig(file, stored);
  assert.equal(config.apiKey, "test-key-from-file");
  assert.equal(config.policy, "fastest");
  assert.equal(config.retries, 2);
  assert.deepEqual(config.skipSites, ["example.com"]);
  assert.deepEqual(warnings, []);
});

test("an invalid value is dropped with a warning and the earlier value stays", () => {
  const { config, warnings } = mergeConfig(
    { retries: 3, policy: "cheapest", delayMs: 500 },
    { retries: -1, policy: "pinned", delayMs: "soon", types: ["recaptcha_v2", "geetest_v4"], enabled: "yes" },
  );
  assert.equal(config.retries, 3);
  assert.equal(config.policy, "cheapest");
  assert.equal(config.delayMs, 500);
  assert.equal(config.enabled, true);
  assert.deepEqual(config.types, DEFAULTS.types);
  assert.equal(warnings.length, 5);
  assert.match(warnings.join("\n"), /retries/);
  assert.match(warnings.join("\n"), /geetest_v4/);
});

test("a warning never repeats the API key", () => {
  const { warnings } = mergeConfig({ apiKey: 12345678 });
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0]!, /12345678/);
});

test("unknown fields are ignored with a warning; a layer that is not an object is ignored", () => {
  const { config, warnings } = mergeConfig({ mode: "token", apiKey: " test-key " }, null, "nonsense", [1]);
  assert.equal(config.apiKey, "test-key");
  assert.deepEqual(warnings, ['config: unknown setting "mode" ignored']);
});

test("apiBase must be https, or http on this machine; a trailing slash is removed", () => {
  assert.equal(mergeConfig({ apiBase: "https://api.example.com/" }).config.apiBase, "https://api.example.com");
  assert.equal(mergeConfig({ apiBase: "http://127.0.0.1:8080" }).config.apiBase, "http://127.0.0.1:8080");
  assert.equal(mergeConfig({ apiBase: "http://localhost:8080/" }).config.apiBase, "http://localhost:8080");
  for (const bad of ["http://api.example.com", "ftp://x", "not a url", "https://user:pw@api.example.com", ""]) {
    const { config, warnings } = mergeConfig({ apiBase: bad });
    assert.equal(config.apiBase, DEFAULTS.apiBase, bad);
    assert.equal(warnings.length, 1, bad);
  }
});

test("proxy is scheme://user:pass@host:port with a known scheme, or null", () => {
  assert.equal(mergeConfig({ proxy: "http://user:pw@10.0.0.1:8080" }).config.proxy, "http://user:pw@10.0.0.1:8080");
  assert.equal(mergeConfig({ proxy: "socks5://10.0.0.1:1080" }).config.proxy, "socks5://10.0.0.1:1080");
  assert.equal(mergeConfig({ proxy: "http://a:b@h:1" }, { proxy: null }).config.proxy, null);
  assert.equal(mergeConfig({ proxy: "" }).config.proxy, null);
  for (const bad of ["10.0.0.1:8080", "ftp://10.0.0.1:21", "http://nohostport", 5]) {
    const { config, warnings } = mergeConfig({ proxy: bad });
    assert.equal(config.proxy, null);
    assert.equal(warnings.length, 1);
    assert.doesNotMatch(warnings[0]!, /10\.0\.0\.1/, "a proxy may hold a password: never echoed");
  }
});

test("limits: retries 0 to 5, delayMs 0 to 60000, at most 10 providers", () => {
  assert.equal(mergeConfig({ retries: 5 }).config.retries, 5);
  assert.equal(mergeConfig({ retries: 6 }).config.retries, DEFAULTS.retries);
  assert.equal(mergeConfig({ retries: 1.5 }).config.retries, DEFAULTS.retries);
  assert.equal(mergeConfig({ delayMs: 60000 }).config.delayMs, 60000);
  assert.equal(mergeConfig({ delayMs: 60001 }).config.delayMs, 0);
  const eleven = Array.from({ length: 11 }, (_, i) => `p${i}`);
  assert.deepEqual(mergeConfig({ providers: eleven }).config.providers, []);
  assert.deepEqual(mergeConfig({ providers: [" acme ", "other"] }).config.providers, ["acme", "other"]);
});

test("policy accepts the three names in any case, and null for the key's own policy", () => {
  assert.equal(mergeConfig({ policy: "Cheapest" }).config.policy, "cheapest");
  assert.equal(mergeConfig({ policy: "fastest" }, { policy: null }).config.policy, null);
  assert.equal(mergeConfig({ policy: "fastest" }, { policy: "" }).config.policy, null);
});

test("routingOf builds the task's routing, or nothing when no routing is set", () => {
  assert.equal(routingOf(DEFAULTS), undefined);
  assert.deepEqual(routingOf({ ...DEFAULTS, policy: "cheapest" }), { policy: "cheapest" });
  assert.deepEqual(routingOf({ ...DEFAULTS, providers: ["acme"], fallback: true }), {
    providers: ["acme"],
    fallback: true,
  });
  assert.deepEqual(routingOf({ ...DEFAULTS, providers: ["acme"], policy: "fastest" }), {
    providers: ["acme"],
    fallback: false,
    policy: "fastest",
  });
  assert.equal(routingOf({ ...DEFAULTS, fallback: true }), undefined, "fallback means nothing without providers");
});

test("pageSettings is what a content script may know: never the key, the proxy or the API address", () => {
  const { config } = mergeConfig({ apiKey: "test-key", proxy: "http://u:p@h:1", delayMs: 250, types: ["turnstile"] });
  assert.deepEqual(pageSettings(config), { types: ["turnstile"], delayMs: 250, notice: true });
  assert.equal(pageSettings(mergeConfig({ notice: false }).config).notice, false);
});

test("dashboardBase is the product's site by default; https, or http on this machine", () => {
  assert.equal(DEFAULTS.dashboardBase, "https://safeconduct.ai");
  assert.equal(mergeConfig({ dashboardBase: "http://127.0.0.1:3000/" }).config.dashboardBase, "http://127.0.0.1:3000");
  assert.equal(mergeConfig({ dashboardBase: "http://localhost:3000" }).config.dashboardBase, "http://localhost:3000");
  for (const bad of ["http://dashboard.example.com", "not a url", "https://user:pw@safeconduct.ai", 7]) {
    const { config, warnings } = mergeConfig({ dashboardBase: bad });
    assert.equal(config.dashboardBase, DEFAULTS.dashboardBase, String(bad));
    assert.equal(warnings.length, 1, String(bad));
  }
});

// ---- what the browser profile adds to config.json: the switch and the connected key ----

const CONNECTION = { apiKey: "test-key-connected", keyId: "key_1", keyName: "Chrome on macOS", connectedAt: 1_700_000_000_000 };

test("no key anywhere: nothing to solve with", () => {
  const e = effectiveConfig({}, {});
  assert.equal(e.config.apiKey, "");
  assert.equal(e.keySource, "none");
  assert.equal(e.keyName, null);
  assert.equal(e.keyId, null);
});

test("a connected key is used when config.json has none", () => {
  const e = effectiveConfig({ apiKey: "", retries: 2 }, { connection: CONNECTION });
  assert.equal(e.config.apiKey, "test-key-connected");
  assert.equal(e.keySource, "connection");
  assert.equal(e.keyName, "Chrome on macOS");
  assert.equal(e.keyId, "key_1");
  assert.equal(e.config.retries, 2);
});

test("a key in config.json wins over a connected key: the script's explicit choice", () => {
  const e = effectiveConfig({ apiKey: "test-key-from-file" }, { connection: CONNECTION });
  assert.equal(e.config.apiKey, "test-key-from-file");
  assert.equal(e.keySource, "config");
  assert.equal(e.keyName, null);
  assert.equal(e.keyId, null, "the file's key is not the connected one: its id is not known");
});

test("the switch's saved position goes over config.json's `enabled`; nothing else is read from the profile", () => {
  assert.equal(effectiveConfig({ enabled: true }, { enabled: false }).config.enabled, false);
  assert.equal(effectiveConfig({ enabled: false }, { enabled: true }).config.enabled, true);
  assert.equal(effectiveConfig({ enabled: false }, {}).config.enabled, false);
  assert.equal(effectiveConfig({}, { enabled: "no" }).config.enabled, true, "a value that is not true or false is ignored");
  // Version 0.1 kept a whole settings object in the profile: it is not a layer any more.
  const stored = { enabled: false, settings: { apiKey: "test-key-old", policy: "fastest" } } as Record<string, unknown>;
  const e = effectiveConfig({}, stored);
  assert.equal(e.config.apiKey, "");
  assert.equal(e.config.policy, null);
  assert.deepEqual(e.warnings, []);
});

test("a saved connection that is not one is no connection", () => {
  assert.deepEqual(parseConnection(CONNECTION), CONNECTION);
  for (const bad of [null, "key", {}, { ...CONNECTION, apiKey: "" }, { ...CONNECTION, apiKey: 5 }, { ...CONNECTION, keyName: undefined }]) {
    assert.equal(parseConnection(bad), null);
    assert.equal(effectiveConfig({}, { connection: bad }).keySource, "none");
  }
});

// ---- the popup's choices (0.3): policy and types, under what config.json sets ----

test("the shipped config.json sets only the key and the two addresses, so nothing is locked", () => {
  const shipped = JSON.parse(readFileSync(new URL("../../src/config.json", import.meta.url), "utf8"));
  assert.deepEqual(Object.keys(shipped).sort(), ["apiBase", "apiKey", "dashboardBase"]);
  const e = effectiveConfig(shipped, { choices: { policy: "fastest", types: ["turnstile"] } });
  assert.deepEqual(e.locked, { policy: false, types: false });
  assert.equal(e.config.policy, "fastest");
  assert.deepEqual(e.config.types, ["turnstile"]);
});

test("notice: on by default; config.json can switch it off", () => {
  assert.equal(DEFAULTS.notice, true);
  assert.equal(mergeConfig({ notice: false }).config.notice, false);
  assert.equal(mergeConfig({ notice: "no" }).warnings.length, 1);
});

test("the popup's choices fill what config.json leaves open", () => {
  const e = effectiveConfig({ apiKey: "" }, { choices: { policy: "cheapest", types: ["hcaptcha", "turnstile"] } });
  assert.equal(e.config.policy, "cheapest");
  assert.deepEqual(e.config.types, ["hcaptcha", "turnstile"]);
  assert.deepEqual(e.choices, { policy: "cheapest", types: ["hcaptcha", "turnstile"] });
  assert.deepEqual(e.locked, { policy: false, types: false });
});

test("a value config.json sets always wins over the popup's choice, and is locked", () => {
  const e = effectiveConfig({ policy: "fastest", types: ["recaptcha_v2"] }, { choices: { policy: "cheapest", types: ["turnstile"] } });
  assert.equal(e.config.policy, "fastest");
  assert.deepEqual(e.config.types, ["recaptcha_v2"]);
  assert.deepEqual(e.locked, { policy: true, types: true });
  const onlyPolicy = effectiveConfig({ policy: "fastest" }, { choices: { policy: "cheapest", types: ["turnstile"] } });
  assert.deepEqual(onlyPolicy.locked, { policy: true, types: false });
  assert.deepEqual(onlyPolicy.config.types, ["turnstile"]);
});

test("null in config.json is not set: the choice stays and nothing is locked", () => {
  const e = effectiveConfig({ policy: null, types: null }, { choices: { policy: "cheapest", types: ["turnstile"] } });
  assert.equal(e.config.policy, "cheapest");
  assert.deepEqual(e.config.types, ["turnstile"]);
  assert.deepEqual(e.locked, { policy: false, types: false });
  assert.deepEqual(e.warnings, []);
});

test("a value config.json gets wrong locks nothing: the warning, and the choice applies", () => {
  const e = effectiveConfig({ policy: "slowest" }, { choices: { policy: "cheapest" } });
  assert.equal(e.config.policy, "cheapest");
  assert.equal(e.locked.policy, false);
  assert.equal(e.warnings.length, 1);
});

test("the switch is still the profile's: it goes over config.json's enabled", () => {
  assert.equal(effectiveConfig({ enabled: true }, { enabled: false, choices: {} }).config.enabled, false);
});

test("choices: only policy and types, checked; anything else is dropped without a word", () => {
  assert.deepEqual(parseChoices({ policy: "Fastest", types: ["turnstile"], apiKey: "x", proxy: "http://a:b@h:1" }), { policy: "fastest", types: ["turnstile"] });
  assert.deepEqual(parseChoices({ policy: "pinned", types: ["geetest_v4"] }), {});
  assert.deepEqual(parseChoices({ policy: null }), {});
  for (const bad of [null, "x", [1], undefined]) assert.deepEqual(parseChoices(bad), {});
  const e = effectiveConfig({}, { choices: { apiKey: "test-key-sneaky", policy: "cheapest" } });
  assert.equal(e.config.apiKey, "");
  assert.deepEqual(e.warnings, []);
});

test("applyChoice: a policy, back to the key's with null; types, back to the default when all six are on", () => {
  assert.deepEqual(applyChoice({}, { policy: "cheapest" }), { policy: "cheapest" });
  assert.deepEqual(applyChoice({ policy: "cheapest", types: ["turnstile"] }, { policy: null }), { types: ["turnstile"] });
  assert.deepEqual(applyChoice({}, { types: ["turnstile", "hcaptcha"] }), { types: ["hcaptcha", "turnstile"] }, "in the usual order");
  assert.deepEqual(applyChoice({ types: ["turnstile"] }, { types: [...DEFAULTS.types] }), {});
  assert.deepEqual(applyChoice({ policy: "fastest" }, { policy: "slowest" as never }), { policy: "fastest" }, "a wrong value changes nothing");
});
