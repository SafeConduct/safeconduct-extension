import { test } from "node:test";
import assert from "node:assert/strict";
import { freshNames, NAMES_TTL_MS, namesFromList } from "../../src/shared/providers.ts";
import { ApiError, getProviderNames, type Deps } from "../../src/shared/api.ts";

const NOW = 1_800_000_000_000;

test("the names in the API's public provider list", () => {
  const list = {
    computedAt: "2026-12-15T10:00:00Z",
    providers: [
      { provider: "capmonster", name: "CapMonster Cloud", product: "captcha", price: "0.0006" },
      { provider: "solvecaptcha", name: "SolveCaptcha" },
      { provider: "nameless" },
      { provider: "blank", name: "  " },
      { provider: 7, name: "Seven" },
      { provider: "long", name: "x".repeat(200) },
      "junk",
      null,
    ],
  };
  assert.deepEqual(namesFromList(list), { capmonster: "CapMonster Cloud", solvecaptcha: "SolveCaptcha", long: "x".repeat(40) });
  for (const junk of [null, 5, "x", [], {}, { providers: "no" }]) assert.deepEqual(namesFromList(junk), {});
  assert.equal(Object.keys(namesFromList({ providers: Array.from({ length: 500 }, (_, i) => ({ provider: `p${i}`, name: `P ${i}` })) })).length, 200);
});

test("kept names are used for a day, then read again", () => {
  const kept = { at: NOW, names: { capmonster: "CapMonster Cloud", bad: 5 } };
  assert.deepEqual(freshNames(kept, NOW + 1), { names: { capmonster: "CapMonster Cloud" }, stale: false });
  assert.deepEqual(freshNames(kept, NOW + NAMES_TTL_MS + 1), { names: { capmonster: "CapMonster Cloud" }, stale: true });
  // A clock that went backwards: read again rather than trust it for ever.
  assert.equal(freshNames(kept, NOW - 60_000).stale, true);
  for (const junk of [undefined, null, "x", { at: "now", names: {} }, { at: NOW }]) assert.deepEqual(freshNames(junk, NOW), { names: {}, stale: true });
});

test("the list is read from the API without the key", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const deps: Deps = {
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ providers: [{ provider: "nonecap", name: "NoneCap" }] }), { status: 200 });
    },
    sleep: async () => {},
    now: () => NOW,
  };
  assert.deepEqual(await getProviderNames(deps, "https://api.example.test"), { nonecap: "NoneCap" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.example.test/v1/stats/providers?product=captcha");
  assert.equal(calls[0]!.init?.method ?? "GET", "GET");
  assert.equal(calls[0]!.init?.credentials, "omit");
  assert.equal(new Headers(calls[0]!.init?.headers).has("Authorization"), false);
});

test("a list that cannot be read is an error, not an empty list", async () => {
  const answering = (res: () => Promise<Response>): Deps => ({ fetch: res, sleep: async () => {}, now: () => NOW });
  await assert.rejects(getProviderNames(answering(async () => new Response("nope", { status: 503 })), "https://api.example.test"), (e) => e instanceof ApiError && e.code === "HTTP_503");
  await assert.rejects(getProviderNames(answering(async () => new Response("not json", { status: 200 })), "https://api.example.test"), (e) => e instanceof ApiError && e.code === "BAD_RESPONSE");
  await assert.rejects(getProviderNames(answering(async () => { throw new TypeError("offline"); }), "https://api.example.test"), (e) => e instanceof ApiError && e.code === "NETWORK");
});
