import { SolveFailedError, waitForSolved } from "@safeconduct/playwright";
import { events, expect, result, state, test, TEST_KEY } from "./fixtures.ts";

test("skipSites: on a skipped site nothing is solved and the vendor's own code runs untouched", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-v3", "skipped.localhost"));
  await page.click("#go");
  await expect(result(page)).toHaveText("promise:vendor-recaptcha-v3-token\n");

  await page.goto(pageUrl("turnstile-explicit", "skipped.localhost"));
  await expect(page.locator('#box input[name="cf-turnstile-response"]')).toBeAttached();
  await page.waitForTimeout(800);
  await expect(result(page)).toHaveText("");
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  expect(await events(page)).toEqual([]);
  expect(server.api.tasks).toHaveLength(0);
  expect(server.api.authorizations).toHaveLength(0);
});

test.describe("onlySites", () => {
  test.use({ settings: { onlySites: ["frames.localhost"] } });

  test("solves on the listed site and nowhere else", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("turnstile-explicit"));
    await expect(page.locator('#box input[name="cf-turnstile-response"]')).toBeAttached();
    await page.waitForTimeout(800);
    expect(server.api.tasks).toHaveLength(0);

    await page.goto(pageUrl("turnstile-explicit", "frames.localhost"));
    await waitForSolved(page);
    expect(server.api.tasks).toHaveLength(1);
  });
});

test.describe("a solve that fails", () => {
  test.use({ settings: { retries: 1 } });

  test("after the retries: data-safeconduct is failed, the failed event has the error, the callback is not called", async ({ page, pageUrl, server }) => {
    server.api.script.failTasks = 2;
    await page.goto(pageUrl("turnstile-explicit"));

    const error = await waitForSolved(page).catch((e) => e);
    expect(error).toBeInstanceOf(SolveFailedError);
    expect(error.code).toBe("SOLVE_FAILED");
    expect(error.detail).toEqual({
      type: "turnstile",
      taskId: "tsk_2",
      provider: null,
      cost: null,
      ms: expect.any(Number),
      error: { code: "SOLVE_FAILED", message: "no provider could solve this captcha" },
    });
    await expect(state(page)).toHaveAttribute("data-safeconduct", "failed");
    const seen = await events(page);
    expect(seen.map((e) => e.name)).toEqual(["detected", "failed"]);
    expect(seen[1]!.detail.error?.code).toBe("SOLVE_FAILED");
    await expect(result(page)).toHaveText("");
    await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue("");
    expect(server.api.tasks).toHaveLength(2);
  });

  test("a retry that works: solved with the second task", async ({ page, pageUrl, server }) => {
    server.api.script.failTasks = 1;
    await page.goto(pageUrl("turnstile-explicit"));
    const detail = await waitForSolved(page);
    expect(detail.taskId).toBe("tsk_2");
    await expect(result(page)).toContainText(`callback:${server.tokenOf(2)}`);
    expect(server.api.tasks).toHaveLength(2);
  });

  test("a failed execute() falls back to the vendor's own", async ({ page, pageUrl, server }) => {
    server.api.script.failTasks = 2;
    await page.goto(pageUrl("recaptcha-v3"));
    await page.click("#go");
    await expect(result(page)).toHaveText("promise:vendor-recaptcha-v3-token\n");
    await expect(state(page)).toHaveAttribute("data-safeconduct", "failed");
    expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual(["execute:v3:6LcTEST-v3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx:login"]);
  });
});

test.describe("a wrong API key", () => {
  test.use({ settings: { apiKey: "test-key-that-is-wrong", retries: 3 } });

  test("fails with UNAUTHORIZED, without retrying", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("hcaptcha-explicit"));
    const error = await waitForSolved(page).catch((e) => e);
    expect(error).toBeInstanceOf(SolveFailedError);
    expect(error.detail).toMatchObject({ type: "hcaptcha", taskId: null, error: { code: "UNAUTHORIZED" } });
    await expect(state(page)).toHaveAttribute("data-safeconduct", "failed");
    expect(server.api.authorizations).toEqual(["Bearer test-key-that-is-wrong"]);
    expect(server.api.tasks).toHaveLength(0);
  });
});

test("no balance (402): fails with INSUFFICIENT_BALANCE, without retrying", async ({ page, pageUrl, server }) => {
  server.api.script.noBalance = true;
  await page.goto(pageUrl("recaptcha-declarative"));
  const error = await waitForSolved(page).catch((e) => e);
  expect(error.code).toBe("INSUFFICIENT_BALANCE");
  expect(server.api.authorizations).toHaveLength(1);
});

test("rate limited (429): waits for Retry-After, then solves", async ({ page, pageUrl, server }) => {
  server.api.script.rateLimit = 1;
  await page.goto(pageUrl("turnstile-declarative"));
  const detail = await waitForSolved(page);
  expect(detail.error).toBeNull();
  expect(detail.ms).toBeGreaterThanOrEqual(1000);
  expect(server.api.tasks).toHaveLength(1);
});

test("a task that needs several reads is polled until it is ready", async ({ page, pageUrl, server }) => {
  server.api.script.readyOnPoll = 2;
  await page.goto(pageUrl("turnstile-declarative"));
  await expect(state(page)).toHaveAttribute("data-safeconduct", "solving");
  const detail = await waitForSolved(page);
  expect(server.api.tasks[0]!.polls).toBe(2);
  expect(detail.ms).toBeGreaterThanOrEqual(4000);
});

test.describe("routing, proxy and delay settings", () => {
  test.use({
    settings: { policy: "cheapest", providers: ["fakeprovider", "other"], fallback: true, proxy: "http://user:pw@10.1.2.3:8080", delayMs: 1500 },
  });

  test("are sent with the task; the delay comes first", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("turnstile-declarative"));
    await expect(state(page)).toHaveAttribute("data-safeconduct", "detected");
    await page.waitForTimeout(700);
    expect(server.api.tasks).toHaveLength(0);

    await waitForSolved(page);
    expect(server.api.tasks[0]!.request).toMatchObject({
      proxy: "http://user:pw@10.1.2.3:8080",
      routing: { policy: "cheapest", providers: ["fakeprovider", "other"], fallback: true },
    });
    // The proxy holds a password: like the key, it stays out of the page.
    expect(await page.content()).not.toContain("10.1.2.3");
  });
});

test("the signal is set before the site's callback runs, so a callback that leaves the page does not lose it", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("callback-leaves"));
  await page.waitForURL(/plain\.html\?/);
  const sent = new URL(page.url()).searchParams;
  expect(sent.get("state")).toBe("solved");
  expect(sent.get("events")).toBe("detected,solved");
  expect(sent.get("cf-turnstile-response")).toBe(server.tokenOf(1));
});

test("a page without a captcha gets no signal and costs nothing", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("plain"));
  await page.waitForTimeout(800);
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  expect(server.api.authorizations).toHaveLength(0);
});

test("the API key is not reachable from the page", async ({ page, pageUrl, server, extensionId }) => {
  // The page's own script records every message and every custom event it can see.
  await page.addInitScript(() => {
    const heard: string[] = ((window as any).__heard = []);
    const note = (what: string, value: unknown) => {
      try {
        heard.push(`${what}:${typeof value === "string" ? value : JSON.stringify(value)}`);
      } catch {
        heard.push(`${what}:[unreadable]`);
      }
    };
    window.addEventListener("message", (e) => note("message", e.data));
    const dispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (event: Event) {
      note(`dispatch ${event.type}`, (event as CustomEvent).detail);
      return dispatch.call(this, event);
    };
    for (const name of ["safeconduct-init", "safeconduct-hook-ready"]) {
      window.addEventListener(name, (e) => note(`heard ${name}`, (e as CustomEvent).detail));
    }
  });
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);

  // The key was used: the API saw it.
  expect(server.api.authorizations[0]).toBe(`Bearer ${TEST_KEY}`);

  const seen = await page.evaluate(async (id) => {
    const out: Record<string, unknown> = {};
    out["html"] = document.documentElement.outerHTML;
    out["events"] = JSON.stringify((window as any).__events);
    out["heard"] = JSON.stringify((window as any).__heard);
    out["storage"] = JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]);
    // Every global the page can read, one level deep.
    const globals: string[] = [];
    for (const name of Object.getOwnPropertyNames(window)) {
      try {
        const value = (window as any)[name];
        globals.push(typeof value === "function" ? "" : typeof value === "object" ? JSON.stringify(value) : String(value));
      } catch {
        // unreadable is fine
      }
    }
    out["globals"] = globals.join("\n");
    out["extensionApi"] = typeof (globalThis as any).chrome?.storage + "," + typeof (globalThis as any).chrome?.runtime?.sendMessage;
    for (const file of ["config.json", "background.js", "manifest.json"]) {
      out[file] = await fetch(`chrome-extension://${id}/${file}`).then(
        (r) => r.text(),
        () => "blocked",
      );
    }
    return out;
  }, extensionId);

  for (const [where, text] of Object.entries(seen)) {
    expect(String(text), `the key must not be in ${where}`).not.toContain(TEST_KEY);
    expect(String(text), `no part of the key in ${where}`).not.toContain("test-key");
  }
  expect(seen["extensionApi"]).toBe("undefined,undefined");
  expect(seen["config.json"]).toBe("blocked");
  expect(seen["background.js"]).toBe("blocked");
  expect(seen["manifest.json"]).toBe("blocked");
  // The token is given to the site (that is the point) but is not in the signal.
  expect(seen["events"]).not.toContain(server.tokenOf(1));
  expect(String(seen["html"]).match(/data-safeconduct-detail="[^"]*"/)?.[0]).not.toContain("fake-token");
});

test("waitForSolved gives up after its timeout when there is nothing to solve", async ({ page, pageUrl }) => {
  await page.goto(pageUrl("plain"));
  await expect(waitForSolved(page, { timeout: 500 })).rejects.toThrow(/Timeout/);
});

// A long solve, end to end. It cannot show the worker being stopped: a browser driven
// by Playwright keeps the worker while it is attached. test/unit/awake.test.ts covers that.
test("a solve that takes 45 seconds: the background worker stays until the token comes", async ({ page, pageUrl, server }) => {
  test.setTimeout(120_000);
  server.api.script.readyOnPoll = 22; // polled every 2 s: about 45 seconds
  await page.goto(pageUrl("recaptcha-declarative"));
  const detail = await waitForSolved(page, { timeout: 100_000 });
  expect(detail.error).toBeNull();
  expect(server.api.tasks).toHaveLength(1);
});
