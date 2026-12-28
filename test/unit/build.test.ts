import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EXTENSION_ID, extensionIdOf, releaseProblem, storeManifest, variant } from "../../scripts/variant.ts";

const manifest = JSON.parse(readFileSync(new URL("../../src/manifest.json", import.meta.url), "utf8"));
const config = JSON.parse(readFileSync(new URL("../../src/config.json", import.meta.url), "utf8"));

test("the release build: the version, and only the SafeConduct site may talk to the extension", () => {
  const built = variant(manifest, config, "1.2.3");
  assert.equal(built.manifest["version"], "1.2.3");
  assert.deepEqual(built.manifest["externally_connectable"], { matches: ["https://safeconduct.ai/*"] });
  assert.deepEqual(built.config, config);
  assert.equal(built.development, false);
  assert.equal(releaseProblem(built.manifest, built.config), null);
  assert.equal(manifest.version, "0.0.0", "the source is not changed");
});

test("a development build adds its dashboard to the manifest and opens it for connecting", () => {
  for (const dashboard of ["http://127.0.0.1:3000", "http://localhost:3000/"]) {
    const origin = dashboard.replace(/\/$/, "");
    const built = variant(manifest, config, "1.2.3", { dashboard });
    assert.deepEqual(built.manifest["externally_connectable"], { matches: ["https://safeconduct.ai/*", `${origin}/*`] });
    assert.equal(built.config["dashboardBase"], origin);
    assert.equal(built.config["apiBase"], "https://api.safeconduct.ai");
    assert.equal(built.development, true);
    assert.match(releaseProblem(built.manifest, built.config) ?? "", /development build/);
  }
  assert.deepEqual(manifest.externally_connectable, { matches: ["https://safeconduct.ai/*"] }, "the source is not changed");
});

test("a development build can call another API address too", () => {
  const built = variant(manifest, config, "1.2.3", { dashboard: "http://localhost:3000", api: "http://localhost:8080/" });
  assert.equal(built.config["apiBase"], "http://localhost:8080");
  const apiOnly = variant(manifest, config, "1.2.3", { api: "http://localhost:8080" });
  assert.deepEqual(apiOnly.manifest["externally_connectable"], { matches: ["https://safeconduct.ai/*"] });
  assert.equal(apiOnly.development, true);
  assert.match(releaseProblem(apiOnly.manifest, apiOnly.config) ?? "", /another API/);
});

test("an address that the settings would refuse stops the build", () => {
  assert.throws(() => variant(manifest, config, "1.2.3", { dashboard: "http://dashboard.example.com" }), /DASHBOARD=.*https:\/\//);
  assert.throws(() => variant(manifest, config, "1.2.3", { dashboard: "nonsense" }), /DASHBOARD=nonsense/);
  assert.throws(() => variant(manifest, config, "1.2.3", { api: "ftp://x" }), /API=ftp/);
});

test("every build to load unpacked keeps the manifest's key, so it has the one id; a build without it is no release", () => {
  for (const built of [variant(manifest, config, "1.2.3"), variant(manifest, config, "1.2.3", { dashboard: "http://127.0.0.1:3000" })]) {
    assert.equal(extensionIdOf(built.manifest["key"] as string), EXTENSION_ID);
  }
  const { key: _key, ...keyless } = variant(manifest, config, "1.2.3").manifest;
  assert.match(releaseProblem(keyless, config) ?? "", /no key/);
  assert.match(releaseProblem({ ...keyless, key: Buffer.from("another key").toString("base64") }, config) ?? "", /another id/);
});

test("the zip for a browser store has no key in its manifest, and is otherwise the same", () => {
  const built = variant(manifest, config, "1.2.3").manifest;
  const store = storeManifest(built);
  assert.equal("key" in store, false);
  assert.deepEqual({ ...store, key: built["key"] }, built);
  assert.deepEqual(Object.keys(store), Object.keys(built).filter((name) => name !== "key"));
  assert.equal(typeof built["key"], "string", "the build itself is not changed");
});

test("a build with a key in config.json is never a release", () => {
  const built = variant(manifest, { ...config, apiKey: "test-key" }, "1.2.3");
  assert.match(releaseProblem(built.manifest, built.config) ?? "", /holds an API key/);
});
