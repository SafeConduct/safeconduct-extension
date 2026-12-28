// The local server behind the end-to-end tests: the fixture pages, a stand-in for
// the dashboard's pages, and a fake SafeConduct API written by hand from the public
// spec (https://api.safeconduct.ai/openapi.yaml): create a task, read it (queued,
// then ready with a made-up token), read the balance, and the public provider list.
// Failures can be scripted.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";

export const TEST_KEY = "test-key-for-the-fake-api";
/** A second key the fake API takes: another account's, or one that gets removed. */
export const OTHER_KEY = "test-key-of-another-account";
const PAGES = new URL("./fixtures/pages/", import.meta.url);
/** What the tests answer for the dashboard's pages (the connect page, Credits, Keys). */
export const DASHBOARD_PAGE = new URL("./fixtures/dashboard.html", import.meta.url);
const DASHBOARD_PATHS = ["/connect/extension", "/credits", "/keys", "/tasks"];

// TaskRequest in the spec: these fields and no others ("Unknown fields are refused").
const TASK_FIELDS = [
  "type", "websiteURL", "websiteKey", "isInvisible", "pageAction", "minScore", "enterprisePayload",
  "data", "pageData", "challenge", "apiServer", "awsWaf", "userAgent", "proxy", "routing",
];
const TASK_TYPES = [
  "recaptcha_v2", "recaptcha_v2_enterprise", "recaptcha_v3", "recaptcha_v3_enterprise", "turnstile",
  "hcaptcha", "hcaptcha_enterprise", "captchafox", "geetest_v3", "geetest_v4", "aws_waf",
];

export interface FakeTask {
  id: string;
  request: Record<string, any>;
  polls: number;
  fails: boolean;
}

export interface FakeApi {
  /** Every task created, in order. */
  tasks: FakeTask[];
  /** The Authorization header of every API request that needs a key. */
  authorizations: string[];
  balanceReads: number;
  /** The Authorization header ("" for none) of every read of the public provider list. */
  providerReads: string[];
  /** The keys the API takes. Removing one is what removing a key in the dashboard does. */
  keys: Set<string>;
  /** Scripted behaviour. */
  script: {
    /** The first N tasks end as failed. */
    failTasks: number;
    /** Creating a task answers 402 INSUFFICIENT_BALANCE. */
    noBalance: boolean;
    /** Creating a task answers 402 SPEND_CAP_REACHED: the key's daily cap is used up. */
    spendCap: boolean;
    /** What GET /v1/balance says. */
    balance: string;
    /** The next N create requests answer 429 with Retry-After: 1. */
    rateLimit: number;
    /** A task is ready on this read (1: the first). */
    readyOnPoll: number;
    /** GET /v1/stats/providers answers 503. */
    noProviderList: boolean;
    /** The key's own policy, as GET /v1/balance names it from 0.3's API; null: an older API, which does not. */
    keyPolicy: string | null;
  };
}

export interface TestServer {
  origin: string;
  port: number;
  api: FakeApi;
  /** The token the fake API gives task number n (1 is the first). */
  tokenOf(n: number): string;
  close(): Promise<void>;
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}
const fail = (res: ServerResponse, status: number, code: string, message: string, headers?: Record<string, string>) =>
  send(res, status, { error: { code, message } }, headers);

async function body(req: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}

export async function startServer(): Promise<TestServer> {
  const api: FakeApi = {
    tasks: [],
    authorizations: [],
    balanceReads: 0,
    providerReads: [],
    keys: new Set([TEST_KEY, OTHER_KEY]),
    script: { failTasks: 0, noBalance: false, spendCap: false, balance: "12.50", rateLimit: 0, readyOnPoll: 1, noProviderList: false, keyPolicy: "balanced" },
  };
  const tokenOf = (n: number) => `fake-token-${n}-${"x".repeat(40)}`;

  function view(task: FakeTask): Record<string, unknown> {
    const n = api.tasks.indexOf(task) + 1;
    const base = {
      id: task.id,
      type: task.request.type,
      site: new URL(task.request.websiteURL).hostname,
      policy: task.request.routing?.policy ?? "balanced",
      reserved: "0.0020",
      createdAt: "2026-01-01T00:00:00Z",
    };
    if (task.polls < api.script.readyOnPoll) return { ...base, status: task.polls === 0 ? "queued" : "running" };
    const finishedAt = "2026-01-01T00:00:02Z";
    if (task.fails) {
      return {
        ...base, status: "failed", finishedAt,
        error: { code: "SOLVE_FAILED", message: "no provider could solve this captcha" },
        attempts: [{ n: 1, provider: "fakeprovider", code: "UNSOLVABLE", durationMs: 1800 }],
      };
    }
    return {
      ...base, status: "ready", finishedAt,
      solution: { token: tokenOf(n) },
      provider: "fakeprovider",
      cost: "0.0012",
      attempts: [{ n: 1, provider: "fakeprovider", durationMs: 1800 }],
    };
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const authorization = req.headers.authorization ?? "";
    // Public: the same list for everyone, no key asked for.
    if (req.method === "GET" && path === "/v1/stats/providers") {
      api.providerReads.push(authorization);
      if (api.script.noProviderList) return fail(res, 503, "UNAVAILABLE", "the numbers are not ready");
      return send(res, 200, {
        computedAt: "2026-01-01T00:00:00Z",
        windowHours: 24,
        providers: [{ provider: "fakeprovider", name: "Fake Provider", product: "captcha", kind: "token", status: "active", price: "0.0012" }],
      });
    }
    api.authorizations.push(authorization);
    if (!authorization.startsWith("Bearer ") || !api.keys.has(authorization.slice(7))) {
      return fail(res, 401, "UNAUTHORIZED", "the API key is missing, invalid or revoked", { "WWW-Authenticate": "Bearer" });
    }
    if (req.method === "GET" && path === "/v1/balance") {
      api.balanceReads++;
      return send(res, 200, { balance: api.script.balance, currency: "USD", ...(api.script.keyPolicy === null ? {} : { policy: api.script.keyPolicy }) });
    }
    if (req.method === "POST" && path === "/v1/tasks") {
      let request: Record<string, any>;
      try {
        request = JSON.parse(await body(req));
      } catch {
        return fail(res, 400, "BAD_PARAMS", "the body is not JSON");
      }
      const unknown = Object.keys(request).filter((k) => !TASK_FIELDS.includes(k));
      if (unknown.length) return fail(res, 400, "BAD_PARAMS", `unknown field ${unknown[0]}`);
      if (!TASK_TYPES.includes(request.type)) return fail(res, 400, "UNSUPPORTED_TYPE", "unknown captcha type");
      if (!/^https?:\/\//.test(request.websiteURL ?? "")) return fail(res, 400, "BAD_URL", "websiteURL must be an absolute http or https URL");
      if (typeof request.websiteKey !== "string" || !request.websiteKey) return fail(res, 400, "BAD_SITEKEY", "websiteKey is required");
      if (api.script.rateLimit > 0) {
        api.script.rateLimit--;
        return fail(res, 429, "RATE_LIMITED", "too many new tasks per second", { "Retry-After": "1" });
      }
      if (api.script.noBalance) return fail(res, 402, "INSUFFICIENT_BALANCE", "the balance is too low");
      if (api.script.spendCap) return fail(res, 402, "SPEND_CAP_REACHED", "this key's daily spending cap is reached");
      const task: FakeTask = { id: `tsk_${api.tasks.length + 1}`, request, polls: 0, fails: api.tasks.length < api.script.failTasks };
      api.tasks.push(task);
      return send(res, 201, view(task), { Location: `/v1/tasks/${task.id}` });
    }
    const read = /^\/v1\/tasks\/([^/]+)$/.exec(path);
    if (req.method === "GET" && read) {
      const task = api.tasks.find((t) => t.id === read[1]);
      if (!task) return fail(res, 404, "NOT_FOUND", "no such task");
      task.polls++;
      return send(res, 200, view(task));
    }
    return fail(res, 404, "NOT_FOUND", "no such route");
  }

  const server = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const done = path.startsWith("/v1/")
      ? handleApi(req, res, path)
      : (async () => {
          if (DASHBOARD_PATHS.includes(path)) {
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            res.end(await readFile(DASHBOARD_PAGE));
            return;
          }
          const name = /^\/pages\/([a-z0-9-]+\.html)$/.exec(path)?.[1];
          if (!name) return fail(res, 404, "NOT_FOUND", "no such page");
          try {
            const html = await readFile(new URL(name, PAGES));
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
            res.end(html);
          } catch {
            fail(res, 404, "NOT_FOUND", "no such page");
          }
        })();
    done.catch((err) => fail(res, 500, "INTERNAL", String(err)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    port,
    api,
    tokenOf,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
