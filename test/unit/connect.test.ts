import { test } from "node:test";
import assert from "node:assert/strict";
import {
  answerExternal,
  connectUrl,
  EXTENSION_NAME,
  externalMatch,
  newState,
  parsePending,
  PENDING_TTL_MS,
  suggestedName,
  type ExternalContext,
} from "../../src/shared/connect.ts";

const NOW = 1_800_000_000_000;
const STATE = "0123456789abcdef0123456789abcdef";
const SITE = "https://safeconduct.ai";
const ctx = (over: Partial<ExternalContext> = {}): ExternalContext => ({
  dashboardBase: SITE,
  pending: { state: STATE, startedAt: NOW - 60_000 },
  now: NOW,
  version: "0.2.0",
  ...over,
});
const ping = { type: "safeconduct:ping", v: 1, state: STATE };
const connect = { type: "safeconduct:connect", v: 1, state: STATE, apiKey: "test-key-handed-over", key: { id: "key_1", name: "Chrome on macOS" } };

// ---- starting a connect ---------------------------------------------------------

test("a state is 32 hex characters from 16 random bytes", () => {
  const state = newState((bytes) => bytes.fill(0xab));
  assert.equal(state, "ab".repeat(16));
  assert.match(newState((bytes) => crypto.getRandomValues(bytes)), /^[0-9a-f]{32}$/);
});

test("the page the button opens: /connect/extension with the extension's id, the state, a name and v=1", () => {
  const url = new URL(connectUrl(SITE, "abcdefghijklmnopabcdefghijklmnop", STATE, "Chrome on macOS"));
  assert.equal(url.origin + url.pathname, "https://safeconduct.ai/connect/extension");
  assert.deepEqual(Object.fromEntries(url.searchParams), { ext: "abcdefghijklmnopabcdefghijklmnop", state: STATE, name: "Chrome on macOS", v: "1" });
  assert.equal(
    connectUrl("http://localhost:3000", "abc", STATE, "Edge on Windows"),
    `http://localhost:3000/connect/extension?ext=abc&state=${STATE}&name=Edge+on+Windows&v=1`,
  );
});

test("the connect page's address names the key this browser had, so the site can offer it again", () => {
  const withKey = (keyId: unknown) => Object.fromEntries(new URL(connectUrl(SITE, "abc", STATE, "Chrome on macOS", keyId as string)).searchParams);
  assert.deepEqual(withKey("0b9c5c0e-8a51-4f0c-9d0b-6f1f6f6f6f6f"), { ext: "abc", state: STATE, name: "Chrome on macOS", v: "1", key: "0b9c5c0e-8a51-4f0c-9d0b-6f1f6f6f6f6f" });
  assert.equal(withKey("key_test_1")["key"], "key_test_1");
  // nothing, or something that is not an id: no hint
  for (const none of [undefined, null, "", "a b", "x".repeat(65), 7, "../keys"]) assert.equal("key" in withKey(none), false, String(none));
});

test("the suggested key name: browser and platform, from the browser's own description or the user agent", () => {
  const brands = (...names: string[]) => names.map((brand) => ({ brand, version: "140" }));
  assert.equal(suggestedName({ brands: brands("Chromium", "Google Chrome", "Not?A_Brand"), platform: "macOS" }, ""), "Chrome on macOS");
  assert.equal(suggestedName({ brands: brands("Not;A=Brand", "Microsoft Edge", "Chromium"), platform: "Windows" }, ""), "Edge on Windows");
  assert.equal(suggestedName({ brands: brands("Chromium", "Not.A/Brand"), platform: "Linux" }, ""), "Chromium on Linux");
  assert.equal(suggestedName({ brands: brands("Brave", "Chromium"), platform: "" }, ""), "Brave");
  const ua = (rest: string) => `Mozilla/5.0 ${rest}`;
  assert.equal(suggestedName(undefined, ua("(Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")), "Chrome on macOS");
  assert.equal(suggestedName(undefined, ua("(Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0")), "Edge on Windows");
  assert.equal(suggestedName(undefined, ua("(X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0")), "Firefox on Linux");
  assert.equal(suggestedName({ brands: [], platform: "" }, ua("(X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36")), "Chrome on ChromeOS");
  assert.equal(suggestedName(undefined, ""), "Browser extension");
  assert.equal(suggestedName(undefined, "curl/8.0"), "Browser extension");
});

test("a started connect is good for 30 minutes", () => {
  assert.equal(PENDING_TTL_MS, 30 * 60_000);
  const pending = { state: STATE, startedAt: NOW, tabId: 7 };
  assert.deepEqual(parsePending(pending, NOW), pending);
  assert.deepEqual(parsePending(pending, NOW + PENDING_TTL_MS - 1), pending);
  assert.equal(parsePending(pending, NOW + PENDING_TTL_MS), null);
  assert.equal(parsePending({ state: STATE, startedAt: NOW + 120_000 }, NOW), null, "a start in the future is no start");
  for (const bad of [undefined, null, "x", {}, { state: "short", startedAt: NOW }, { state: STATE }, { state: STATE.toUpperCase(), startedAt: NOW }]) {
    assert.equal(parsePending(bad, NOW), null);
  }
});

test("the match pattern a development build adds to the manifest for its dashboard", () => {
  assert.equal(externalMatch("http://127.0.0.1:3000"), "http://127.0.0.1:3000/*");
  assert.equal(externalMatch("http://localhost:3000/"), "http://localhost:3000/*");
  assert.equal(externalMatch("https://safeconduct.ai"), "https://safeconduct.ai/*");
  assert.equal(externalMatch("https://staging.example.com/app"), "https://staging.example.com/*");
});

// ---- the two messages from the dashboard's page ----------------------------------

test("ping with the state of the started connect: the extension says who it is", () => {
  const { reply, connection } = answerExternal(ping, SITE, ctx());
  // closes: this version closes the connect page's tab when the page asks (0.2.3).
  assert.deepEqual(reply, { ok: true, name: "SafeConduct Captcha Solver", version: "0.2.0", closes: true });
  assert.equal(EXTENSION_NAME, "SafeConduct Captcha Solver");
  assert.equal(connection, undefined, "a ping connects nothing and uses nothing up");
});

test("ping with an unknown or expired state, or when no connect was started: STATE_MISMATCH", () => {
  const mismatch = { ok: false, error: "STATE_MISMATCH" };
  assert.deepEqual(answerExternal({ ...ping, state: "f".repeat(32) }, SITE, ctx()).reply, mismatch);
  assert.deepEqual(answerExternal(ping, SITE, ctx({ pending: null })).reply, mismatch);
  assert.deepEqual(answerExternal(ping, SITE, ctx({ pending: { state: STATE, startedAt: NOW - PENDING_TTL_MS } })).reply, mismatch);
});

test("connect hands over the key: it is kept with its name and id, and the answer is ok", () => {
  const { reply, connection } = answerExternal(connect, SITE, ctx());
  assert.deepEqual(reply, { ok: true });
  assert.deepEqual(connection, { apiKey: "test-key-handed-over", keyId: "key_1", keyName: "Chrome on macOS", connectedAt: NOW });
});

test("connect with a wrong, expired or already used state: STATE_MISMATCH and nothing is kept", () => {
  const cases: ExternalContext[] = [
    ctx({ pending: { state: "e".repeat(32), startedAt: NOW } }),
    ctx({ pending: { state: STATE, startedAt: NOW - PENDING_TTL_MS - 1 } }),
    // After a connect the state is forgotten: the same message again finds none.
    ctx({ pending: null }),
  ];
  for (const c of cases) {
    const { reply, connection } = answerExternal(connect, SITE, c);
    assert.deepEqual(reply, { ok: false, error: "STATE_MISMATCH" });
    assert.equal(connection, undefined);
  }
});

test("a sender that is not the dashboard gets no answer at all, whatever it sends", () => {
  for (const origin of ["https://evil.example", "https://safeconduct.ai.evil.example", "http://safeconduct.ai", "https://app.safeconduct.ai", "null", "", undefined]) {
    for (const message of [ping, connect, { type: "nonsense" }]) {
      const { reply, connection } = answerExternal(message, origin, ctx());
      assert.equal(reply, null, String(origin));
      assert.equal(connection, undefined);
    }
  }
  // A development build's dashboard is the only one it answers: the real site gets nothing there.
  const dev = ctx({ dashboardBase: "http://127.0.0.1:3000" });
  assert.equal(answerExternal(ping, SITE, dev).reply, null);
  assert.deepEqual(answerExternal(ping, "http://127.0.0.1:3000", dev).reply, { ok: true, name: EXTENSION_NAME, version: "0.2.0", closes: true });
  assert.equal(answerExternal(ping, "http://127.0.0.1:3001", dev).reply, null);
  assert.equal(answerExternal(ping, "http://localhost:3000", dev).reply, null);
});

// The connect page's "Close this tab": a page cannot close a tab it did not open once the tab
// has been anywhere else (a sign-in), so it asks the extension, which opened the tab.
test("close, from the connect page: the extension is told to close that tab; no state is needed, the connect is over by then", () => {
  const close = { type: "safeconduct:close", v: 1 };
  const page = "https://safeconduct.ai/connect/extension?ext=abcdefghijklmnopabcdefghijklmnop&state=" + STATE;
  for (const pending of [null, { state: STATE, startedAt: NOW - 60_000 }]) {
    const answer = answerExternal(close, SITE, ctx({ pending, page }));
    assert.deepEqual(answer, { reply: { ok: true }, closeTab: true });
  }
  // Only the connect page: no other page of the site, and nobody who does not say where they are.
  for (const elsewhere of ["https://safeconduct.ai/keys", "https://safeconduct.ai/connect/extension/more", "https://safeconduct.ai/", "not an address", undefined]) {
    const answer = answerExternal(close, SITE, ctx({ ...(elsewhere === undefined ? {} : { page: elsewhere }) }));
    assert.deepEqual(answer, { reply: { ok: false, error: "BAD_MESSAGE" } }, String(elsewhere));
  }
  assert.deepEqual(answerExternal({ ...close, v: 2 }, SITE, ctx({ page })), { reply: { ok: false, error: "BAD_MESSAGE" } });
  // Another site gets no answer, as for every message.
  assert.deepEqual(answerExternal(close, "https://example.com", ctx({ page: "https://example.com/connect/extension" })), { reply: null });
  // No other message closes anything.
  assert.equal(answerExternal(ping, SITE, ctx({ page })).closeTab, undefined);
  assert.equal(answerExternal(connect, SITE, ctx({ page })).closeTab, undefined);
});

test("a message that is not one of the three, or is malformed: BAD_MESSAGE, and the state stays good", () => {
  const bad: unknown[] = [
    null,
    "safeconduct:ping",
    {},
    { type: "safeconduct:other", v: 1, state: STATE },
    { ...ping, v: 2 },
    { ...ping, state: 5 },
    { ...connect, v: 2 },
    { ...connect, apiKey: "" },
    { ...connect, apiKey: 42 },
    { ...connect, apiKey: "test-key with space" },
    { ...connect, apiKey: "x".repeat(600) },
    { ...connect, key: undefined },
    { ...connect, key: { id: "key_1" } },
    { ...connect, key: { id: 1, name: "Chrome" } },
    { ...connect, key: { id: "key_1", name: "  " } },
    { ...connect, key: { id: "key_1", name: "n".repeat(300) } },
  ];
  for (const message of bad) {
    const { reply, connection } = answerExternal(message, SITE, ctx());
    assert.deepEqual(reply, { ok: false, error: "BAD_MESSAGE" }, JSON.stringify(message));
    assert.equal(connection, undefined);
  }
  // A malformed connect with a wrong state is still a bad message: the shape is checked first.
  assert.deepEqual(answerExternal({ ...connect, state: "nope", apiKey: "" }, SITE, ctx()).reply, { ok: false, error: "BAD_MESSAGE" });
});

test("no answer ever repeats the key", () => {
  for (const c of [ctx(), ctx({ pending: null })]) {
    for (const message of [connect, { ...connect, key: null }]) {
      assert.doesNotMatch(JSON.stringify(answerExternal(message, SITE, c).reply), /test-key/);
    }
  }
});

test("the key's name is trimmed", () => {
  const { connection } = answerExternal({ ...connect, key: { id: "key_1", name: "  Work laptop " } }, SITE, ctx());
  assert.equal(connection?.keyName, "Work laptop");
});
