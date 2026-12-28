// The SafeConduct API client the background worker uses: create a task, poll it,
// try again when that can help. Written against the public spec
// (https://api.safeconduct.ai/openapi.yaml). fetch, the clock and the wait are
// passed in, so the tests run it with fakes.

import { routingOf, type Config } from "./config.ts";
import { classifyWidget, INVALID_SITEKEY, taskType, type WidgetParams } from "./detect.ts";
import { namesFromList, type Names } from "./providers.ts";
import type { Tried } from "./view.ts";

export interface TaskRequest {
  type: string;
  websiteURL: string;
  websiteKey: string;
  isInvisible?: boolean;
  pageAction?: string;
  enterprisePayload?: { s: string };
  data?: string;
  userAgent?: string;
  proxy?: string;
  routing?: { providers?: string[]; fallback?: boolean; policy?: string };
}

/** A task as the API returns it. Unknown fields and new status values are tolerated. */
export interface Task {
  id: string;
  type: string;
  status: string;
  site?: string;
  policy?: string;
  solution?: { token: string; respKey?: string; userAgent?: string };
  error?: { code: string; message: string };
  provider?: string;
  cost?: string;
  /** Every attempt, in order: the solver, its error code (none for the one that solved it), how long it took. */
  attempts?: Array<{ n: number; provider: string; code?: string; durationMs: number }>;
}

export interface Balance {
  /** The key's own routing policy ("balanced", "cheapest", "fastest", "pinned"); an API before 0.3's does not send it. */
  policy?: string;
  balance: string;
  currency: string;
}

export interface Deps {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

export interface Credentials {
  apiBase: string;
  apiKey: string;
}

export interface SolveOptions {
  /** Time between two reads of the task. */
  pollMs?: number;
  /** How long one task may take before the wait is given up. */
  timeoutMs?: number;
  /** Aborted when nobody waits for the token any more (the page went away). */
  signal?: AbortSignal;
  /** Told each task's id as soon as the task exists, before it is solved. */
  onTask?: (taskId: string) => void;
}

export const POLL_MS = 2_000;
export const TIMEOUT_MS = 120_000;
const MAX_RETRY_AFTER_S = 60;

/**
 * Every failure of a solve. `code` is the API's public error code (UNAUTHORIZED,
 * INSUFFICIENT_BALANCE, RATE_LIMITED, ...), the failed task's own code, or one of
 * ours: NO_API_KEY, INVALID_SITEKEY, NETWORK, TIMEOUT, HTTP_<status>, TASK_FAILED, BAD_RESPONSE, ABANDONED.
 */
export class ApiError extends Error {
  code: string;
  /** The HTTP status, for errors the API answered. */
  status?: number;
  /** Seconds, from Retry-After. */
  retryAfter?: number;
  /** The task, when one was created. */
  taskId?: string;
  /** Could the same solve work as a new task? */
  retryable = false;
  /** The API said the task failed: its end was seen, and a failed task is not charged. */
  finished?: boolean;
  /** What the task tried, as far as the last read of it said. */
  tried?: Tried[];

  constructor(code: string, message: string, extra: Partial<Pick<ApiError, "status" | "retryAfter" | "taskId" | "retryable" | "finished" | "tried">> = {}) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    Object.assign(this, extra);
  }
}

async function request<T>(deps: Deps, cred: Credentials, method: string, path: string, body?: unknown): Promise<T> {
  if (!cred.apiKey) throw new ApiError("NO_API_KEY", "no API key: connect your account from the extension's popup, or put a key into config.json");
  let res: Response;
  try {
    res = await deps.fetch(cred.apiBase + path, {
      method,
      headers: {
        Authorization: `Bearer ${cred.apiKey}`,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      cache: "no-store",
    });
  } catch (cause) {
    throw new ApiError("NETWORK", `the API could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = undefined;
  }
  if (res.ok && json && typeof json === "object") return json as T;

  const error = (json as { error?: { code?: unknown; message?: unknown } } | undefined)?.error;
  const code = typeof error?.code === "string" ? error.code : res.ok ? "BAD_RESPONSE" : `HTTP_${res.status}`;
  const message = typeof error?.message === "string" ? error.message : `the API answered HTTP ${res.status}`;
  const retryAfter = Number.parseInt(res.headers.get("Retry-After") ?? "", 10);
  throw new ApiError(code, message, {
    status: res.status,
    retryAfter: Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
    // A new task can work once the rate limit passes (429) or a provider is back (503).
    retryable: res.status === 429 || res.status === 503,
  });
}

/** A task's attempts as the extension keeps them. Anything not in the API's shape is left out. */
export function triedOf(task: Task): Tried[] {
  if (!Array.isArray(task.attempts)) return [];
  return task.attempts.flatMap((a: unknown) => {
    const { provider, code, durationMs } = (a ?? {}) as Record<string, unknown>;
    if (typeof provider !== "string" || typeof durationMs !== "number") return [];
    return [{ provider, code: typeof code === "string" ? code : null, ms: durationMs }];
  });
}

function abandoned(signal: AbortSignal | undefined, taskId?: string): void {
  if (signal?.aborted) throw new ApiError("ABANDONED", "the page stopped waiting for this solve", { taskId });
}

/**
 * One task: POST /v1/tasks, then GET /v1/tasks/{id} every `pollMs` until it is ready
 * or failed. Never one long request: a browser stops a background worker whose
 * request waits too long. Resolves with the ready task; rejects with an ApiError.
 */
export async function solveOnce(deps: Deps, cred: Credentials, body: TaskRequest, options: SolveOptions = {}): Promise<Task> {
  const pollMs = options.pollMs ?? POLL_MS;
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  abandoned(options.signal);
  const started = deps.now();
  let task = await request<Task>(deps, cred, "POST", "/v1/tasks", body);
  const id = task.id;
  options.onTask?.(id);

  for (;;) {
    if (task.status === "ready") {
      if (typeof task.solution?.token === "string" && task.solution.token) return task;
      throw new ApiError("BAD_RESPONSE", "the task is ready but has no token", { taskId: id });
    }
    if (task.status === "failed") {
      throw new ApiError(task.error?.code ?? "TASK_FAILED", task.error?.message ?? "the task failed", {
        taskId: id,
        retryable: true,
        finished: true,
        tried: triedOf(task),
      });
    }
    if (deps.now() - started >= timeoutMs) {
      throw new ApiError("TIMEOUT", `no result after ${Math.round(timeoutMs / 1000)} s; the task may still finish and be charged`, {
        taskId: id,
        finished: false,
        tried: triedOf(task),
      });
    }
    await deps.sleep(Math.min(pollMs, Math.max(0, started + timeoutMs - deps.now())));
    abandoned(options.signal, id);
    try {
      task = await request<Task>(deps, cred, "GET", `/v1/tasks/${encodeURIComponent(id)}`);
    } catch (e) {
      // The task exists and is running: a read that fails for a moment is simply made again.
      const passing = e instanceof ApiError && (e.code === "NETWORK" || e.status === 429 || (e.status ?? 0) >= 500);
      if (!passing) {
        if (e instanceof ApiError) e.taskId = id;
        throw e;
      }
    }
  }
}

/**
 * A solve with retries: after a failed task, a rate limit (429, waiting Retry-After
 * first) or "no provider right now" (503), a new task is created, `retries` times
 * at most. Nothing else is retried; in particular a create request that got no
 * answer is not repeated, so one captcha is never charged twice by accident.
 */
export async function solve(
  deps: Deps,
  cred: Credentials,
  body: TaskRequest,
  options: SolveOptions & { retries?: number } = {},
): Promise<{ task: Task; attempts: number }> {
  const retries = options.retries ?? 0;
  for (let attempt = 1; ; attempt++) {
    try {
      return { task: await solveOnce(deps, cred, body, options), attempts: attempt };
    } catch (e) {
      if (!(e instanceof ApiError) || !e.retryable || attempt > retries) throw e;
      if (e.status === 429) await deps.sleep(Math.min(e.retryAfter ?? 2, MAX_RETRY_AFTER_S) * 1000);
      else if (e.status === 503) await deps.sleep(2_000);
      abandoned(options.signal, e.taskId);
    }
  }
}

/** GET /v1/tasks/{id}: one read, to see how a task ended after the page stopped waiting. */
export function getTask(deps: Deps, cred: Credentials, taskId: string): Promise<Task> {
  return request<Task>(deps, cred, "GET", `/v1/tasks/${encodeURIComponent(taskId)}`);
}

/** GET /v1/balance. */
export function getBalance(deps: Deps, cred: Credentials): Promise<Balance> {
  return request<Balance>(deps, cred, "GET", "/v1/balance");
}

/**
 * POST /v1/tasks/{id}/report tells the API whether a token worked. Version 1 of the
 * extension does not call it: it cannot yet tell that a site refused a token.
 */
export function reportTask(deps: Deps, cred: Credentials, taskId: string, verdict: "correct" | "incorrect"): Promise<unknown> {
  return request(deps, cred, "POST", `/v1/tasks/${encodeURIComponent(taskId)}/report`, { verdict });
}

/**
 * The task's own fields for a widget on a page: its type, the page, the sitekey and
 * what that type takes. Nothing about who asks. The popup's sitekey finder copies
 * exactly this. The task type follows the sitekey (see classifyWidget); a sitekey
 * that cannot be one throws INVALID_SITEKEY.
 */
export function taskFields(widget: WidgetParams, pageUrl: string): TaskRequest {
  const p = classifyWidget(widget);
  if (!p) throw new ApiError(INVALID_SITEKEY.code, INVALID_SITEKEY.message);
  const type = taskType(p);
  const body: TaskRequest = { type, websiteURL: pageUrl, websiteKey: p.sitekey };
  if (type.startsWith("recaptcha_v2") && p.invisible) body.isInvisible = true;
  if ((type.startsWith("recaptcha_v3") || type === "turnstile") && p.action) body.pageAction = p.action;
  if (type === "recaptcha_v2_enterprise" && p.s) body.enterprisePayload = { s: p.s };
  if (type === "turnstile" && p.cdata) body.data = p.cdata;
  return body;
}

/**
 * The task request for a widget on a page, with the settings' proxy and routing.
 * The task type follows the sitekey (see classifyWidget); a sitekey that cannot be
 * one throws INVALID_SITEKEY, so no request is ever made for it.
 */
export function buildTaskRequest(widget: WidgetParams, pageUrl: string, userAgent: string, config: Config): TaskRequest {
  const body = taskFields(widget, pageUrl);
  if (userAgent) body.userAgent = userAgent;
  if (config.proxy) body.proxy = config.proxy;
  const routing = routingOf(config);
  if (routing) body.routing = routing;
  return body;
}

/**
 * The solvers' names, from the public list GET /v1/stats/providers. No key is sent:
 * the list is the same for everyone.
 */
export async function getProviderNames(deps: Deps, apiBase: string): Promise<Names> {
  let res: Response;
  try {
    res = await deps.fetch(`${apiBase}/v1/stats/providers?product=captcha`, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
    });
  } catch (cause) {
    throw new ApiError("NETWORK", `the API could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!res.ok) throw new ApiError(`HTTP_${res.status}`, `the API answered HTTP ${res.status}`, { status: res.status });
  try {
    return namesFromList(await res.json());
  } catch {
    throw new ApiError("BAD_RESPONSE", "the provider list is not JSON");
  }
}
