import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiError, buildTaskRequest, getBalance, getTask, taskFields, solve, solveOnce, type Deps } from "../../src/shared/api.ts";
import { DEFAULTS } from "../../src/shared/config.ts";

const KEY = "test-key-not-real";
const BASE = "https://api.example.test";
const TURNSTILE_KEY = "0x4AAAAAAAExampleExample";
const RECAPTCHA_KEY = "6Lc" + "x".repeat(37);
const HCAPTCHA_KEY = "a1b2c3d4-0000-4000-8000-000000000001";
const BODY = { type: "turnstile", websiteURL: "https://example.com/", websiteKey: TURNSTILE_KEY } as const;

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  at: number;
}
type Reply = { status: number; json?: unknown; headers?: Record<string, string> } | Error;

/** A fake fetch with scripted replies, and a fake clock: sleep() moves the time, nothing really waits. */
function fake(replies: Reply[] | ((call: Call) => Reply)) {
  let time = 1_000_000;
  const calls: Call[] = [];
  const sleeps: number[] = [];
  const deps: Deps = {
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    fetch: async (url, init) => {
      const call: Call = {
        method: init?.method ?? "GET",
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
        at: time,
      };
      calls.push(call);
      const reply = typeof replies === "function" ? replies(call) : replies.shift();
      if (!reply) throw new Error(`unexpected request ${call.method} ${call.url}`);
      if (reply instanceof Error) throw reply;
      return new Response(reply.json === undefined ? "" : JSON.stringify(reply.json), {
        status: reply.status,
        headers: reply.headers,
      });
    },
  };
  return { deps, calls, sleeps, advance: (ms: number) => (time += ms) };
}

const task = (status: string, extra: object = {}) => ({
  id: "tsk_1",
  type: "turnstile",
  status,
  reserved: "0.0020",
  createdAt: "2026-01-01T00:00:00Z",
  ...extra,
});
const err = (code: string, message = "nope") => ({ error: { code, message } });
const cfg = { apiBase: BASE, apiKey: KEY };

test("create, then poll every 2 seconds until ready", async () => {
  const f = fake([
    { status: 201, json: task("queued") },
    { status: 200, json: task("running") },
    { status: 200, json: task("some_new_status") },
    { status: 200, json: task("ready", { solution: { token: "TOKEN" }, provider: "acme", cost: "0.0012" }) },
  ]);
  const done = await solveOnce(f.deps, cfg, BODY);
  assert.equal(done.solution?.token, "TOKEN");
  assert.equal(done.provider, "acme");
  assert.equal(done.cost, "0.0012");

  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url}`), [
    `POST ${BASE}/v1/tasks`,
    `GET ${BASE}/v1/tasks/tsk_1`,
    `GET ${BASE}/v1/tasks/tsk_1`,
    `GET ${BASE}/v1/tasks/tsk_1`,
  ]);
  assert.deepEqual(f.sleeps, [2000, 2000, 2000]);
  assert.deepEqual(f.calls[0]!.body, BODY);
  for (const c of f.calls) assert.equal(c.headers["Authorization"], `Bearer ${KEY}`);
  assert.equal(f.calls[0]!.headers["Content-Type"], "application/json");
});

test("a task that is ready when created needs no poll", async () => {
  const f = fake([{ status: 201, json: task("ready", { solution: { token: "T" } }) }]);
  assert.equal((await solveOnce(f.deps, cfg, BODY)).solution?.token, "T");
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.sleeps, []);
});

test("no key: nothing is sent", async () => {
  const f = fake([]);
  await assert.rejects(solveOnce(f.deps, { apiBase: BASE, apiKey: "" }, BODY), (e: ApiError) => e.code === "NO_API_KEY");
  assert.equal(f.calls.length, 0);
});

test("401: UNAUTHORIZED, with the API's message and status", async () => {
  const f = fake([{ status: 401, json: err("UNAUTHORIZED", "the API key is invalid") }]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => {
    assert.ok(e instanceof ApiError);
    assert.equal(e.code, "UNAUTHORIZED");
    assert.equal(e.status, 401);
    assert.equal(e.message, "the API key is invalid");
    assert.equal(e.retryable, false);
    return true;
  });
});

test("402: INSUFFICIENT_BALANCE or SPEND_CAP_REACHED, never retried", async () => {
  for (const code of ["INSUFFICIENT_BALANCE", "SPEND_CAP_REACHED"]) {
    const f = fake([{ status: 402, json: err(code) }]);
    await assert.rejects(solve(f.deps, cfg, BODY, { retries: 3 }), (e: ApiError) => e.code === code && e.status === 402);
    assert.equal(f.calls.length, 1, code);
  }
});

test("429: RATE_LIMITED with Retry-After in seconds", async () => {
  const f = fake([{ status: 429, json: err("RATE_LIMITED"), headers: { "Retry-After": "7" } }]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => {
    assert.equal(e.code, "RATE_LIMITED");
    assert.equal(e.retryAfter, 7);
    assert.equal(e.retryable, true);
    return true;
  });
});

test("an error reply that is not the API's JSON becomes HTTP_<status>", async () => {
  const f = fake([{ status: 502 }]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => e.code === "HTTP_502" && e.status === 502);
});

test("a failed task: the task's own error code, with the task id", async () => {
  const f = fake([
    { status: 201, json: task("queued") },
    { status: 200, json: task("failed", { error: { code: "SOLVE_FAILED", message: "no provider solved it" } }) },
  ]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => {
    assert.equal(e.code, "SOLVE_FAILED");
    assert.equal(e.message, "no provider solved it");
    assert.equal(e.taskId, "tsk_1");
    assert.equal(e.retryable, true);
    return true;
  });
});

test("a failed task without an error body, and a ready task without a token", async () => {
  let f = fake([{ status: 201, json: task("failed") }]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => e.code === "TASK_FAILED" && e.taskId === "tsk_1");
  f = fake([{ status: 201, json: task("ready") }]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => e.code === "BAD_RESPONSE" && !e.retryable);
});

test("timeout: polling stops at the limit and the error carries the task id", async () => {
  const f = fake((call) => (call.method === "POST" ? { status: 201, json: task("queued") } : { status: 200, json: task("running") }));
  await assert.rejects(solveOnce(f.deps, cfg, BODY, { timeoutMs: 10_000 }), (e: ApiError) => {
    assert.equal(e.code, "TIMEOUT");
    assert.equal(e.taskId, "tsk_1");
    assert.equal(e.retryable, false);
    return true;
  });
  assert.equal(f.calls.length, 1 + 5, "one create, then a poll at 2, 4, 6, 8 and 10 seconds");
  assert.equal(f.calls.at(-1)!.at - f.calls[0]!.at, 10_000);
});

test("a poll that fails for a moment (network, 5xx, 429) is tried again", async () => {
  const f = fake([
    { status: 201, json: task("queued") },
    new TypeError("fetch failed"),
    { status: 503, json: err("INTERNAL") },
    { status: 429, json: err("RATE_LIMITED") },
    { status: 200, json: task("ready", { solution: { token: "T" } }) },
  ]);
  assert.equal((await solveOnce(f.deps, cfg, BODY)).solution?.token, "T");
  assert.equal(f.calls.length, 5);
});

test("a poll refused for good (401, 404) ends the solve", async () => {
  const f = fake([
    { status: 201, json: task("queued") },
    { status: 404, json: err("NOT_FOUND") },
  ]);
  await assert.rejects(solveOnce(f.deps, cfg, BODY), (e: ApiError) => e.code === "NOT_FOUND" && e.taskId === "tsk_1");
});

test("the create request is never sent twice after a network failure", async () => {
  const f = fake([new TypeError("fetch failed")]);
  await assert.rejects(solve(f.deps, cfg, BODY, { retries: 3 }), (e: ApiError) => e.code === "NETWORK" && !e.retryable);
  assert.equal(f.calls.length, 1);
});

test("retries: a failed task is solved again as a new task, up to the limit", async () => {
  const failed = { status: 200, json: task("failed", { error: { code: "SOLVE_FAILED", message: "x" } }) };
  const f = fake([
    { status: 201, json: task("queued") },
    failed,
    { status: 201, json: task("queued", { id: "tsk_2" }) },
    { status: 200, json: task("ready", { id: "tsk_2", solution: { token: "T2" } }) },
  ]);
  const out = await solve(f.deps, cfg, BODY, { retries: 1 });
  assert.equal(out.task.id, "tsk_2");
  assert.equal(out.attempts, 2);

  const g = fake((call) => (call.method === "POST" ? { status: 201, json: task("queued") } : failed));
  await assert.rejects(solve(g.deps, cfg, BODY, { retries: 2 }), (e: ApiError) => e.code === "SOLVE_FAILED");
  assert.equal(g.calls.filter((c) => c.method === "POST").length, 3, "the first try and two retries");

  const h = fake((call) => (call.method === "POST" ? { status: 201, json: task("queued") } : failed));
  await assert.rejects(solve(h.deps, cfg, BODY, { retries: 0 }));
  assert.equal(h.calls.filter((c) => c.method === "POST").length, 1);
});

test("retries: 429 waits for Retry-After first (60 seconds at most); 503 waits 2 seconds", async () => {
  const f = fake([
    { status: 429, json: err("RATE_LIMITED"), headers: { "Retry-After": "3" } },
    { status: 429, json: err("TOO_MANY_IN_FLIGHT"), headers: { "Retry-After": "900" } },
    { status: 503, json: err("NO_PROVIDER_AVAILABLE") },
    { status: 201, json: task("ready", { solution: { token: "T" } }) },
  ]);
  const out = await solve(f.deps, cfg, BODY, { retries: 3 });
  assert.equal(out.attempts, 4);
  assert.deepEqual(f.sleeps, [3000, 60_000, 2000]);
});

test("retries: errors that would repeat are not retried", async () => {
  for (const reply of [
    { status: 400, json: err("BAD_SITEKEY") },
    { status: 401, json: err("UNAUTHORIZED") },
    { status: 403, json: err("FORBIDDEN") },
  ]) {
    const f = fake([reply]);
    await assert.rejects(solve(f.deps, cfg, BODY, { retries: 3 }), (e: ApiError) => e.status === reply.status);
    assert.equal(f.calls.length, 1);
  }
});

test("a solve can be abandoned: no more requests after the signal", async () => {
  const stop = new AbortController();
  const f = fake((call) => {
    if (call.method === "POST") return { status: 201, json: task("queued") };
    stop.abort();
    return { status: 200, json: task("running") };
  });
  await assert.rejects(solve(f.deps, cfg, BODY, { retries: 2, signal: stop.signal }), (e: ApiError) => e.code === "ABANDONED");
  assert.equal(f.calls.length, 2);
});

test("what a failed task tried, and whether its end was seen", async () => {
  const attempts = [
    { n: 1, provider: "capsolver", code: "UNSOLVABLE", durationMs: 8200 },
    { n: 2, provider: "twocaptcha", code: "TIMEOUT", durationMs: 60000 },
  ];
  const f = fake([{ status: 201, json: task("running") }, { status: 200, json: task("failed", { error: { code: "UNSOLVABLE", message: "x" }, attempts }) }]);
  const e = await solveOnce(f.deps, cfg, BODY).catch((x) => x);
  assert.ok(e instanceof ApiError);
  assert.equal(e.finished, true, "the API said how it ended");
  assert.deepEqual(e.tried, [
    { provider: "capsolver", code: "UNSOLVABLE", ms: 8200 },
    { provider: "twocaptcha", code: "TIMEOUT", ms: 60000 },
  ]);

  // The wait ran out: what had been tried by the last read, and the end not seen.
  let n = 0;
  const slow = fake(() => (n++ === 0 ? { status: 201, json: task("queued") } : { status: 200, json: task("running", { attempts: [attempts[0]] }) }));
  const t = await solveOnce(slow.deps, cfg, BODY, { timeoutMs: 10_000 }).catch((x) => x);
  assert.equal(t.code, "TIMEOUT");
  assert.equal(t.finished, false);
  assert.deepEqual(t.tried, [{ provider: "capsolver", code: "UNSOLVABLE", ms: 8200 }]);

  // Attempts that are not the API's shape are left out, not trusted.
  const odd = fake([{ status: 201, json: task("failed", { error: { code: "UNSOLVABLE", message: "x" }, attempts: [{ provider: 3 }, "x", { n: 1, provider: "acme", durationMs: 5 }] }) }]);
  const o = await solveOnce(odd.deps, cfg, BODY).catch((x) => x);
  assert.deepEqual(o.tried, [{ provider: "acme", code: null, ms: 5 }]);
});

test("the task's id is told as soon as the task exists, once per task", async () => {
  const seen: string[] = [];
  const f = fake([
    { status: 201, json: task("queued", { id: "tsk_a" }) },
    { status: 200, json: task("failed", { id: "tsk_a", error: { code: "UNSOLVABLE", message: "x" } }) },
    { status: 201, json: task("queued", { id: "tsk_b" }) },
    { status: 200, json: task("ready", { id: "tsk_b", solution: { token: "T" } }) },
  ]);
  await solve(f.deps, cfg, BODY, { retries: 1, onTask: (id) => seen.push(id) });
  assert.deepEqual(seen, ["tsk_a", "tsk_b"]);
});

test("one read of a task, to see how it ended", async () => {
  const f = fake([{ status: 200, json: task("ready", { id: "tsk 9", provider: "acme", cost: "0.0020", solution: { token: "T" } }) }]);
  const t = await getTask(f.deps, cfg, "tsk 9");
  assert.equal(t.status, "ready");
  assert.equal(t.cost, "0.0020");
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url}`), [`GET ${BASE}/v1/tasks/tsk%209`]);
});

test("balance", async () => {
  const f = fake([{ status: 200, json: { balance: "12.50", currency: "USD" } }]);
  assert.deepEqual(await getBalance(f.deps, cfg), { balance: "12.50", currency: "USD" });
  assert.equal(f.calls[0]!.url, `${BASE}/v1/balance`);
  assert.equal(f.calls[0]!.headers["Authorization"], `Bearer ${KEY}`);
});

test("the task request: only the fields the widget has, plus user agent, proxy and routing", () => {
  assert.deepEqual(
    buildTaskRequest({ kind: "turnstile", sitekey: TURNSTILE_KEY }, "https://example.com/login", "UA/1.0", DEFAULTS),
    { type: "turnstile", websiteURL: "https://example.com/login", websiteKey: TURNSTILE_KEY, userAgent: "UA/1.0" },
  );
  assert.deepEqual(
    buildTaskRequest(
      { kind: "turnstile", sitekey: TURNSTILE_KEY, action: "login", cdata: "c7" },
      "https://example.com/",
      "UA/1.0",
      { ...DEFAULTS, proxy: "http://u:p@h:1", policy: "cheapest", providers: ["acme"], fallback: true },
    ),
    {
      type: "turnstile",
      websiteURL: "https://example.com/",
      websiteKey: TURNSTILE_KEY,
      pageAction: "login",
      data: "c7",
      userAgent: "UA/1.0",
      proxy: "http://u:p@h:1",
      routing: { providers: ["acme"], fallback: true, policy: "cheapest" },
    },
  );
  assert.deepEqual(
    buildTaskRequest({ kind: "recaptcha", sitekey: RECAPTCHA_KEY, version: "v2", invisible: true }, "https://example.com/", "", DEFAULTS),
    { type: "recaptcha_v2", websiteURL: "https://example.com/", websiteKey: RECAPTCHA_KEY, isInvisible: true },
  );
  assert.deepEqual(
    buildTaskRequest(
      { kind: "recaptcha", sitekey: RECAPTCHA_KEY, version: "v3", enterprise: true, action: "checkout", s: "ignored for v3" },
      "https://example.com/",
      "UA",
      DEFAULTS,
    ),
    { type: "recaptcha_v3_enterprise", websiteURL: "https://example.com/", websiteKey: RECAPTCHA_KEY, pageAction: "checkout", userAgent: "UA" },
  );
  assert.deepEqual(
    buildTaskRequest({ kind: "recaptcha", sitekey: RECAPTCHA_KEY, enterprise: true, s: "opaque" }, "https://example.com/", "UA", DEFAULTS)
      .enterprisePayload,
    { s: "opaque" },
  );
  assert.deepEqual(buildTaskRequest({ kind: "hcaptcha", sitekey: HCAPTCHA_KEY, invisible: true }, "https://example.com/", "UA", DEFAULTS), {
    type: "hcaptcha",
    websiteURL: "https://example.com/",
    websiteKey: HCAPTCHA_KEY,
    userAgent: "UA",
  });
});

test("the task request follows the sitekey, not the markup: an hCaptcha key in reCAPTCHA markup is an hCaptcha task", () => {
  assert.deepEqual(
    buildTaskRequest(
      { kind: "recaptcha", sitekey: HCAPTCHA_KEY, version: "v2", enterprise: false, invisible: true, callbackName: "done" },
      "https://example.com/",
      "UA",
      DEFAULTS,
    ),
    { type: "hcaptcha", websiteURL: "https://example.com/", websiteKey: HCAPTCHA_KEY, userAgent: "UA" },
  );
});

test("no task request for a sitekey that cannot be one", () => {
  for (const sitekey of ["{{ hcaptcha_site_key }}", "", "  ", "your-site-key", "6Lc tooshort", "<%= key %>", "undefined"]) {
    assert.throws(
      () => buildTaskRequest({ kind: "hcaptcha", sitekey }, "https://example.com/", "UA", DEFAULTS),
      (e: ApiError) => e instanceof ApiError && e.code === "INVALID_SITEKEY" && !e.retryable,
      sitekey,
    );
  }
});

// ---- the task's own fields (also what the popup's sitekey finder copies) ----------------

test("taskFields: the type, the page, the sitekey, and what the type takes; nothing about who asks", () => {
  assert.deepEqual(taskFields({ kind: "turnstile", sitekey: TURNSTILE_KEY, action: "login", cdata: "order-7", callbackName: "cb" }, "https://example.com/login"), {
    type: "turnstile", websiteURL: "https://example.com/login", websiteKey: TURNSTILE_KEY, pageAction: "login", data: "order-7",
  });
  assert.deepEqual(taskFields({ kind: "recaptcha", sitekey: RECAPTCHA_KEY, version: "v2", enterprise: true, invisible: true, s: "s-value" }, "https://example.com/"), {
    type: "recaptcha_v2_enterprise", websiteURL: "https://example.com/", websiteKey: RECAPTCHA_KEY, isInvisible: true, enterprisePayload: { s: "s-value" },
  });
  assert.deepEqual(taskFields({ kind: "recaptcha", sitekey: RECAPTCHA_KEY, version: "v3", invisible: true, action: "login" }, "https://example.com/"), {
    type: "recaptcha_v3", websiteURL: "https://example.com/", websiteKey: RECAPTCHA_KEY, pageAction: "login",
  });
  assert.deepEqual(taskFields({ kind: "hcaptcha", sitekey: HCAPTCHA_KEY, invisible: true }, "https://example.com/"), {
    type: "hcaptcha", websiteURL: "https://example.com/", websiteKey: HCAPTCHA_KEY,
  });
  assert.throws(() => taskFields({ kind: "turnstile", sitekey: "YOUR_SITE_KEY" }, "https://example.com/"), (err: unknown) => err instanceof ApiError && err.code === "INVALID_SITEKEY");
  // The request of a solve is these fields and then the settings'.
  const settings = { ...DEFAULTS, proxy: "http://user:pass@203.0.113.7:8080" };
  assert.deepEqual(buildTaskRequest({ kind: "turnstile", sitekey: TURNSTILE_KEY }, "https://example.com/", "UA/1.0", settings), {
    ...taskFields({ kind: "turnstile", sitekey: TURNSTILE_KEY }, "https://example.com/"), userAgent: "UA/1.0", proxy: settings.proxy,
  });
});
