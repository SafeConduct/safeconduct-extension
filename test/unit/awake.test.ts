import assert from "node:assert/strict";
import test from "node:test";
import { awake } from "../../src/shared/awake.ts";

// Chrome stops an extension's background worker after 30 seconds without an extension
// API call; fetch() and timers do not count. Every wait of a solve calls one first.
test("every wait of a solve calls an extension API first, so Chrome keeps the worker", async () => {
  const calls: string[] = [];
  const sleep = awake(async (ms) => void calls.push(`sleep ${ms}`), () => void calls.push("ping"));
  await sleep(2000);
  await sleep(2000);
  assert.deepEqual(calls, ["ping", "sleep 2000", "ping", "sleep 2000"]);
});

test("a ping that fails does not stop the wait", async () => {
  let slept = false;
  const sleep = awake(async () => void (slept = true), () => { throw new Error("no chrome here"); });
  await sleep(10);
  assert.equal(slept, true);
});
