import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ago, balanceText, COPY, disconnectQuestion, footKey, foundRow, keyPolicyName, money, moreFound, noteWords, policyLabel, recentRow, routingLine, settingsRows,
  shortHost, skippedText, spentText, statusTile, taskHref, tasksHref, typeName, viewOf,
  type TabStatus,
} from "../../src/shared/view.ts";
import type { HistoryEntry } from "../../src/shared/messages.ts";
import type { FoundCaptcha } from "../../src/shared/find.ts";

const NOW = 1_800_000_000_000;
const status = (over: Partial<TabStatus> = {}): TabStatus => ({
  state: "solved", type: "recaptcha_v2", taskId: "tsk_1", provider: "fakeprovider", cost: "0.0008", ms: 12_400, error: null, since: NOW - 1000, ...over,
});
const failed = (error: string, over: Partial<TabStatus> = {}) => status({ state: "failed", provider: null, cost: null, error, ...over });
const entryOf = (s: TabStatus): HistoryEntry => ({ at: NOW, type: s.type, site: "", provider: s.provider, cost: s.cost, ms: 0, status: "failed", taskId: s.taskId, error: s.error });
const base = { enabled: true, keySource: "connection" as const, gone: false, pending: false, status: null };

// ---- which of the ten screens -------------------------------------------------------

test("without a key: first open, waiting for the tab, or no longer connected", () => {
  const none = { ...base, keySource: "none" as const };
  assert.equal(viewOf(none), "first");
  assert.equal(viewOf({ ...none, pending: true }), "waiting");
  assert.equal(viewOf({ ...none, gone: true }), "gone");
  assert.equal(viewOf({ ...none, gone: true, pending: true }), "waiting", "connecting again is under way");
  // The switch and the page play no part until there is a key.
  assert.equal(viewOf({ ...none, enabled: false, status: status() }), "first");
});

test("with a key and the switch on: what the page's latest captcha says", () => {
  assert.equal(viewOf(base), "idle");
  assert.equal(viewOf({ ...base, status: status({ state: "detected" }) }), "idle");
  assert.equal(viewOf({ ...base, status: status({ state: "solving" }) }), "solving");
  assert.equal(viewOf({ ...base, status: status() }), "solved");
  assert.equal(viewOf({ ...base, status: failed("SOLVE_FAILED") }), "failed");
  assert.equal(viewOf({ ...base, status: failed("INSUFFICIENT_BALANCE", { taskId: null }) }), "nocredits");
  assert.equal(viewOf({ ...base, status: failed("SPEND_CAP_REACHED", { taskId: null }) }), "cap");
});

test("switched off is its own screen, whatever the page says; a key from config.json shows the same screens", () => {
  assert.equal(viewOf({ ...base, enabled: false, status: status() }), "off");
  assert.equal(viewOf({ ...base, keySource: "config" }), "idle");
  assert.equal(viewOf({ ...base, keySource: "config", enabled: false }), "off");
  // A started connect or an old "gone" does not hide a key that works.
  assert.equal(viewOf({ ...base, pending: true, gone: true }), "idle");
});

// ---- the words ----------------------------------------------------------------------

test("the wording of the screens without a key", () => {
  assert.deepEqual(COPY.first, {
    h: "Captchas, solved in this browser",
    p: "Connect your SafeConduct account. Each captcha is sent to a solver that works for the site and paid from your balance.",
    sends: "To solve a captcha, the extension sends SafeConduct and the solver the page's address, the captcha's details and your browser's user agent.",
    button: "Connect your account",
    note: "Solving needs a SafeConduct account.",
  });
  assert.equal(COPY.waiting.h, "Finish in the tab we opened");
  assert.equal(COPY.waiting.p("safeconduct.ai"), "Sign in on safeconduct.ai and create this browser's key. This window updates by itself when you are done.");
  assert.equal(COPY.waiting.link, "Open the tab again");
  assert.deepEqual(COPY.gone, {
    note: { h: "This browser is no longer connected", p: "Its key was removed from your account, or connected in another browser." },
    h: "Connect again",
    p: "You will create a new key for this browser.",
    button: "Connect your account",
  });
});

test("the wording of the notes and of the switched-off screen", () => {
  assert.deepEqual(COPY.off, { h: "The extension is off", p: "Captchas are left alone and nothing is spent. Switch it on to solve again." });
  assert.deepEqual(COPY.nocredits, { h: "Your balance is too low to solve", p: "The captcha on this page was left alone.", button: "Add credits" });
  assert.deepEqual(COPY.cap, {
    h: "Today's spending limit is reached",
    p: "Solving starts again at midnight UTC. You can raise the limit in the dashboard.",
    button: "Change the limit",
  });
  assert.doesNotMatch(COPY.cap.h + COPY.cap.p, /\$/, "the limit's amount is not known here: none is printed");
});

test("captcha types by their names", () => {
  assert.equal(typeName("recaptcha_v2"), "reCAPTCHA v2");
  assert.equal(typeName("recaptcha_v2_enterprise"), "reCAPTCHA v2 Enterprise");
  assert.equal(typeName("recaptcha_v3"), "reCAPTCHA v3");
  assert.equal(typeName("recaptcha_v3_enterprise"), "reCAPTCHA v3 Enterprise");
  assert.equal(typeName("hcaptcha"), "hCaptcha");
  assert.equal(typeName("turnstile"), "Turnstile");
  assert.equal(typeName("something_new"), "something_new");
});

test("the page's tile: nothing here, found, solving with the seconds so far", () => {
  assert.deepEqual(statusTile("idle", null, NOW), { tone: "idle", label: "No captcha on this page", detail: "" });
  assert.deepEqual(statusTile("idle", status({ state: "detected", type: "recaptcha_v3" }), NOW), { tone: "idle", label: "Captcha found", detail: "reCAPTCHA v3" });
  assert.deepEqual(statusTile("solving", status({ state: "solving", since: NOW - 6_400 }), NOW), { tone: "warn", label: "Solving", detail: "reCAPTCHA v2 · 6 s so far" });
  assert.equal(statusTile("solving", status({ state: "solving", since: NOW + 500 }), NOW).detail, "reCAPTCHA v2 · 0 s so far");
});

test("the page's tile: solved says who solved it, the price and the time", () => {
  assert.deepEqual(statusTile("solved", status(), NOW), { tone: "good", label: "Solved", detail: "reCAPTCHA v2 · fakeprovider · $0.0008 · 12.4 s" });
  // Whatever the API left out is left out here too.
  assert.equal(statusTile("solved", status({ provider: null, cost: null, ms: 3_100, type: "turnstile" }), NOW).detail, "Turnstile · 3.1 s");
});

test("the page's tile: a task that failed says why in plain words, what was tried, and that nothing was charged", () => {
  const names = { capsolver: "CapSolver", twocaptcha: "2Captcha" };
  const tried = [
    { provider: "capsolver", code: "UNSOLVABLE", ms: 8_200 },
    { provider: "twocaptcha", code: "TIMEOUT", ms: 60_000 },
  ];
  assert.deepEqual(statusTile("failed", failed("UNSOLVABLE", { type: "hcaptcha", tried }), NOW, names), {
    tone: "bad",
    label: "Not solved",
    detail: "hCaptcha",
    chip: { tone: "ok", text: "Not charged" },
    why: "No solver could solve this captcha.",
    tip: "Reload the page to try again.",
    tried: [
      { n: 1, provider: "CapSolver", words: "couldn't solve it", time: "8.2 s" },
      { n: 2, provider: "2Captcha", words: "took too long", time: "60.0 s" },
    ],
  });
  // A task error the extension does not know reads the same.
  assert.equal(statusTile("failed", failed("SOME_NEW_TASK_ERROR"), NOW).why, "No solver could solve this captcha.");
  // No attempts known: no list.
  assert.deepEqual(statusTile("failed", failed("UNSOLVABLE"), NOW).tried, []);
});

test("the page's tile: our own accounts at the solvers are never the customer's business", () => {
  // Every PROVIDER_* code, INTERNAL and anything new: said as "no solver", per attempt "not available".
  for (const code of ["PROVIDER_NO_BALANCE", "PROVIDER_AUTH", "PROVIDER_IP_BANNED", "PROVIDER_RATE_LIMIT", "PROVIDER_MALFORMED", "PROVIDER_DOWN", "PROVIDER_NO_CAPACITY", "NO_PROVIDER_AVAILABLE", "INTERNAL"]) {
    const tile = statusTile("failed", failed(code, { tried: [{ provider: "capsolver", code, ms: 400 }] }), NOW);
    assert.equal(tile.why, "No solver could solve this captcha.", code);
    assert.equal(tile.tried?.[0]?.words, "not available", code);
    assert.doesNotMatch(JSON.stringify(tile), /balance|PROVIDER_|INTERNAL|auth|banned/i, code);
    assert.doesNotMatch(recentRow(entryOf(failed(code)), NOW).detail, /balance|PROVIDER_|INTERNAL/i, code);
    const noTask = statusTile("failed", failed(code, { taskId: null }), NOW);
    assert.equal(noTask.why, "No solver is available right now.", code);
  }
});

test("the page's tile: what the customer can fix is said, with where", () => {
  const why = (code: string) => {
    const t = statusTile("failed", failed(code, { open: false }), NOW);
    return `${t.why} ${t.tip ?? ""}`.trim();
  };
  assert.equal(why("BAD_PROXY"), "The solver couldn't use your proxy. Check the proxy in config.json.");
  assert.equal(why("PROXY_BANNED"), "The site blocked your proxy. Try another proxy.");
  assert.equal(why("OWN_KEY_REJECTED"), "The solver refused your own key for it. Check your solver keys on SafeConduct.");
  assert.equal(why("OWN_KEY_NO_BALANCE"), "Your own key at the solver has no balance left. Top it up at the solver.");
  assert.equal(why("TIMEOUT"), "The solvers took too long. Reload the page to try again.");
  assert.equal(why("BAD_PARAMS"), "SafeConduct couldn't take this captcha.");
  const attempt = (code: string | null) => statusTile("failed", failed("UNSOLVABLE", { tried: [{ provider: "x", code, ms: 1 }] }), NOW).tried?.[0]?.words;
  assert.equal(attempt("BAD_PROXY"), "couldn't use your proxy");
  assert.equal(attempt("PROXY_BANNED"), "your proxy was blocked");
  assert.equal(attempt("OWN_KEY_REJECTED"), "refused your key");
  assert.equal(attempt("OWN_KEY_NO_BALANCE"), "your key has no balance");
  assert.equal(attempt(null), "solved it");
});

test("the page's tile: no task was made, so no charge, and the reason in plain words", () => {
  const noTask = (code: string) => {
    const t = statusTile("failed", failed(code, { taskId: null }), NOW);
    return [t.label, t.chip?.text ?? "-", t.why, t.tip ?? "-"].join(" | ");
  };
  // Nothing came back: whether the request got through is not known, so nothing is said about the charge.
  assert.equal(noTask("NETWORK"), "Not solved | - | Couldn't reach SafeConduct. | Check your connection, then reload the page.");
  assert.equal(noTask("EXTENSION_ERROR"), "Not solved | - | The extension stopped before the solve started. | Reload the page to try again.");
  assert.equal(noTask("HTTP_502"), "Not solved | - | SafeConduct answered with an error. | Reload the page to try again.");
  assert.equal(noTask("INVALID_SITEKEY"), "Not solved | Not charged | The page's sitekey is not a real one. | -");
  assert.equal(noTask("RATE_LIMITED"), "Not solved | Not charged | Too many solves at once. | Reload the page to try again.");
  assert.equal(noTask("TOO_MANY_IN_FLIGHT"), "Not solved | Not charged | Too many solves at once. | Reload the page to try again.");
  assert.equal(noTask("UNAUTHORIZED"), "Not solved | Not charged | SafeConduct refused this browser's key. | -");
  assert.equal(noTask("NO_API_KEY"), "Not solved | Not charged | There is no key to solve with. | -");
  assert.equal(noTask("DISABLED"), "Not solved | Not charged | The extension is off for this site. | -");
  assert.equal(noTask("BAD_PARAMS"), "Not solved | Not charged | SafeConduct couldn't take this captcha. | -");
  assert.equal(noTask("SOMETHING_NEW"), "Not solved | Not charged | SafeConduct refused the request. | -");
  // The two with a note of their own say only what was left alone, and that it cost nothing.
  assert.deepEqual(statusTile("nocredits", failed("INSUFFICIENT_BALANCE", { taskId: null }), NOW), { tone: "bad", label: "Not solved", detail: "reCAPTCHA v2", chip: { tone: "ok", text: "Not charged" } });
  assert.deepEqual(statusTile("cap", failed("SPEND_CAP_REACHED", { taskId: null, type: "turnstile" }), NOW), { tone: "bad", label: "Not solved", detail: "Turnstile", chip: { tone: "ok", text: "Not charged" } });
});

test("the page's tile: a task whose end was not seen may still be charged", () => {
  const lost = statusTile("failed", failed("EXTENSION_ERROR", { open: true, tried: [{ provider: "capsolver", code: "TIMEOUT", ms: 30_000 }] }), NOW, { capsolver: "CapSolver" });
  assert.deepEqual(
    [lost.tone, lost.label, lost.chip, lost.why, lost.tip],
    ["warn", "Lost track", { tone: "warn", text: "May be charged" }, "The extension stopped watching before the solve ended. The task may still finish.", "Open the task to see how it ended."],
  );
  const late = statusTile("failed", failed("TIMEOUT", { open: true }), NOW);
  assert.deepEqual([late.tone, late.label, late.chip?.text, late.why], ["warn", "No answer yet", "May be charged", "No answer in time. The task may still finish."]);
  const unread = statusTile("failed", failed("BAD_RESPONSE", { open: true }), NOW);
  assert.equal(unread.why, "The extension couldn't read how the task ended. It may still finish.");
  // Saved before 0.2.8, without `open`: the code says it.
  // Saved before 0.2.8, without `open`: the code says whether the end was seen.
  assert.equal(statusTile("failed", failed("TIMEOUT"), NOW).label, "No answer yet");
  assert.equal(statusTile("failed", failed("EXTENSION_ERROR"), NOW).label, "Lost track");
  assert.equal(statusTile("failed", failed("UNSOLVABLE"), NOW).label, "Not solved");
});

test("the page's tile: how the task ended, once the API was asked again", () => {
  const solvedLate = statusTile("failed", failed("EXTENSION_ERROR", {
    open: true,
    late: { status: "solved", provider: "capsolver", cost: "0.0020", code: null },
    tried: [{ provider: "capsolver", code: null, ms: 41_000 }],
  }), NOW, { capsolver: "CapSolver" });
  assert.deepEqual(
    [solvedLate.tone, solvedLate.label, solvedLate.chip, solvedLate.why, solvedLate.tip, solvedLate.tried?.[0]?.words],
    ["warn", "Solved too late", { tone: "warn", text: "Charged $0.0020" }, "CapSolver solved it after the page stopped waiting, so the page didn't get the answer.", "Reload the page to solve it again.", "solved it"],
  );
  const failedLate = statusTile("failed", failed("TIMEOUT", { open: true, late: { status: "failed", provider: null, cost: null, code: "UNSOLVABLE" } }), NOW);
  assert.deepEqual([failedLate.tone, failedLate.label, failedLate.chip?.text, failedLate.why], ["bad", "Not solved", "Not charged", "No solver could solve this captcha."]);
});

test("the balance is shown in dollars and cents, never rounded up", () => {
  const usd = (balance: string) => balanceText({ ok: true, balance, currency: "USD" }, "connection").value;
  assert.equal(usd("8.506568"), "$8.50");
  assert.equal(usd("8.509999"), "$8.50");
  assert.equal(usd("12.4"), "$12.40");
  assert.equal(usd("12"), "$12.00");
  assert.equal(usd("0.004"), "$0.00");
  assert.equal(usd("1234.5"), "$1234.50");
  // anything that is not a plain amount is shown as the API sent it
  assert.equal(usd("-3.2"), "$-3.2");
  assert.equal(balanceText({ ok: true, balance: "8.506568", currency: "EUR" }, "connection").value, "8.506568 EUR");
});

test("money, and how long ago, said with a word", () => {
  assert.equal(money("0.0008"), "$0.0008");
  assert.equal(money("12.40"), "$12.40");
  assert.equal(ago(0), "just now");
  assert.equal(ago(59_000), "just now");
  assert.equal(ago(4 * 60_000 + 20_000), "4 min ago");
  assert.equal(ago(59 * 60_000), "59 min ago");
  assert.equal(ago(2 * 3_600_000 + 5), "2 h ago");
  assert.equal(ago(3 * 86_400_000), "3 d ago");
  assert.equal(ago(-5_000), "just now");
});

test("a long site name is cut from the left, at a dot, so whose site it is stays", () => {
  assert.equal(shortHost("shop.example.com"), "shop.example.com");
  assert.equal(shortHost("www.google.com"), "google.com");
  assert.equal(shortHost("captcha-test.safeconduct-test.workers.dev"), "…safeconduct-test.workers.dev");
  assert.equal(shortHost("www.captcha-test.safeconduct-test.workers.dev"), "…safeconduct-test.workers.dev");
  assert.equal(shortHost("a.b.c.example.com", 14), "…c.example.com");
  assert.equal(shortHost("a.b.c.example.com", 13), "…example.com");
  // Exactly as long as fits: left alone.
  assert.equal(shortHost("abcdefghij.example.com", 22), "abcdefghij.example.com");
  // One long name with no dot to cut at: its end.
  assert.equal(shortHost("x".repeat(20) + "tail", 10), "…xxxxxtail");
  // "www" that is the site's own name, not a prefix.
  assert.equal(shortHost("www.localhost"), "www.localhost");
  assert.equal(shortHost(""), "");
});

test("a line of the recent list: the site, the price, the type and the solver's name, how long ago", () => {
  const entry: HistoryEntry = { at: NOW - 4 * 60_000, type: "turnstile", site: "www.shop.example.com", provider: "fakeprovider", cost: "0.0002", ms: 3_100, status: "solved", taskId: "tsk_2", error: null };
  assert.deepEqual(recentRow(entry, NOW, { fakeprovider: "Fake Provider" }), {
    site: "shop.example.com",
    host: "www.shop.example.com",
    cost: "$0.0002",
    detail: "Turnstile · Fake Provider",
    when: "4 min ago",
    bad: false,
    tone: "good",
    costTone: null,
  });
  // A solver whose name is not known is shown by its id; names that are not the list's own do not count.
  assert.equal(recentRow(entry, NOW).detail, "Turnstile · fakeprovider");
  assert.equal(recentRow({ ...entry, provider: "constructor" }, NOW, {}).detail, "Turnstile · constructor");
  assert.equal(recentRow({ ...entry, provider: null }, NOW).detail, "Turnstile");
});

test("a line of the recent list: not solved, why in a few words, and the charge where the price goes", () => {
  const entry: HistoryEntry = { at: NOW - 9 * 60_000, type: "hcaptcha", site: "", provider: null, cost: null, ms: 3_100, status: "failed", taskId: "tsk_3", error: "UNSOLVABLE" };
  assert.deepEqual(recentRow(entry, NOW), {
    site: "(no site)", host: "", cost: "not charged", detail: "hCaptcha · no solver could solve it", when: "9 min ago", bad: true, tone: "bad", costTone: "mut",
  });
  const row = (over: Partial<HistoryEntry>) => {
    const r = recentRow({ ...entry, ...over }, NOW);
    return `${r.tone} | ${r.detail} | ${r.cost} | ${r.costTone ?? "-"}`;
  };
  assert.equal(row({ taskId: null, error: "INSUFFICIENT_BALANCE" }), "bad | hCaptcha · balance too low | not charged | mut");
  assert.equal(row({ taskId: null, error: "SPEND_CAP_REACHED" }), "bad | hCaptcha · spending limit reached | not charged | mut");
  assert.equal(row({ error: "OWN_KEY_NO_BALANCE" }), "bad | hCaptcha · your solver key is empty | not charged | mut");
  assert.equal(row({ taskId: null, error: "NETWORK" }), "bad | hCaptcha · couldn't reach SafeConduct | — | -");
  assert.equal(row({ error: "EXTENSION_ERROR", open: true }), "warn | hCaptcha · lost track | may be charged | warn");
  assert.equal(row({ error: "TIMEOUT", open: true }), "warn | hCaptcha · no answer yet | may be charged | warn");
  assert.equal(row({ error: "TIMEOUT", open: true, late: { status: "solved", provider: "capsolver", cost: "0.0020", code: null } }), "warn | hCaptcha · solved too late | $0.0020 | warn");
  assert.equal(row({ error: "TIMEOUT", open: true, late: { status: "failed", provider: null, cost: null, code: "UNSOLVABLE" } }), "bad | hCaptcha · no solver could solve it | not charged | mut");
  // Saved by an older version, without `open`: no answer came, so nothing is said about the charge beyond "may".
  for (const error of ["TIMEOUT", "HTTP_502", "BAD_RESPONSE", "EXTENSION_ERROR"]) {
    assert.equal(recentRow({ ...entry, error }, NOW).cost, "may be charged", error);
  }
});

test("where a line and the heading lead: the task's receipt, and this key's tasks", () => {
  assert.equal(taskHref("https://safeconduct.ai", "tsk_2"), "https://safeconduct.ai/tasks?task=tsk_2");
  assert.equal(taskHref("https://safeconduct.ai", "a b&c"), "https://safeconduct.ai/tasks?task=a%20b%26c");
  assert.equal(taskHref("https://safeconduct.ai", null), null);
  assert.equal(tasksHref("https://safeconduct.ai", "key_1"), "https://safeconduct.ai/tasks?key=key_1");
  assert.equal(tasksHref("https://safeconduct.ai", null), "https://safeconduct.ai/tasks");
  assert.equal(tasksHref("https://safeconduct.ai", ""), "https://safeconduct.ai/tasks");
  assert.equal(COPY.recent, "Recent solves");
  assert.equal(COPY.allTasks, "All tasks ↗");
});

test("the page's tile names the solver as the list does", () => {
  assert.equal(statusTile("solved", status(), NOW, { fakeprovider: "Fake Provider" }).detail, "reCAPTCHA v2 · Fake Provider · $0.0008 · 12.4 s");
});

test("the footer: \"Key\" in front of the key's name, what was spent today, and the question before disconnecting", () => {
  assert.deepEqual(footKey("connection", "Chrome on macOS"), { label: "Key", name: "Chrome on macOS" });
  assert.deepEqual(footKey("connection", ""), { label: "", name: "This browser's key" });
  assert.deepEqual(footKey("config", null), { label: "", name: "Key from config.json" });
  assert.equal(COPY.keys, "Keys ↗");
  assert.equal(spentText(4_100), "$0.0041 today");
  assert.equal(spentText(0), "$0.00 today");
  assert.match(COPY.spentNote, /this browser/);
  assert.match(COPY.spentNote, /midnight UTC/);
  assert.deepEqual(disconnectQuestion("Chrome on macOS"), {
    h: "Disconnect this browser?",
    p: "The key “Chrome on macOS” stays in your account until you remove it under Keys.",
    no: "Cancel",
    yes: "Disconnect",
  });
  assert.equal(disconnectQuestion("").p, "Its key stays in your account until you remove it under Keys.");
  assert.equal(disconnectQuestion(null).p, "Its key stays in your account until you remove it under Keys.");
});

test("the balance tile says why there is no number", () => {
  assert.deepEqual(balanceText(null, "connection"), { value: "…", note: "" });
  assert.deepEqual(balanceText({ ok: true, balance: "12.40", currency: "USD" }, "connection"), { value: "$12.40", note: "" });
  assert.deepEqual(balanceText({ ok: true, balance: "9.00", currency: "EUR" }, "connection"), { value: "9.00 EUR", note: "" });
  assert.deepEqual(balanceText({ ok: false, code: "NETWORK", message: "x" }, "connection"), { value: "—", note: "The API could not be reached." });
  assert.deepEqual(balanceText({ ok: false, code: "UNAUTHORIZED", message: "x" }, "config"), { value: "—", note: "The API refused the key in config.json." });
  assert.deepEqual(balanceText({ ok: false, code: "HTTP_500", message: "x" }, "connection"), { value: "—", note: "The balance could not be read (HTTP_500)." });
});

// ---- the sitekey finder -----------------------------------------------------------------

const V3_KEY = "6LcTEST-v3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const found = (over: Partial<FoundCaptcha> = {}): FoundCaptcha => ({ p: { kind: "turnstile", sitekey: "0x4AAAAAAATESTexplicit" }, pageUrl: "https://shop.example/login", ...over });

test("a found captcha's line: its type and what the API is told about it, then the sitekey", () => {
  assert.deepEqual(foundRow(found(), "shop.example"), {
    title: "Turnstile",
    sitekey: "0x4AAAAAAATESTexplicit",
    notes: [],
    request: '{\n  "type": "turnstile",\n  "websiteURL": "https://shop.example/login",\n  "websiteKey": "0x4AAAAAAATESTexplicit"\n}',
  });
  assert.equal(foundRow(found({ p: { kind: "turnstile", sitekey: "0x4AAAAAAATESTexplicit", action: "login", cdata: "order-7" } }), "shop.example").title, "Turnstile · action “login” · cData “order-7”");
  const v3 = foundRow(found({ p: { kind: "recaptcha", sitekey: V3_KEY, version: "v3", enterprise: true, invisible: true, action: "login" } }), "shop.example");
  assert.equal(v3.title, "reCAPTCHA v3 Enterprise · action “login”", "v3 is never visible: the word would say nothing");
  assert.deepEqual(JSON.parse(v3.request!), { type: "recaptcha_v3_enterprise", websiteURL: "https://shop.example/login", websiteKey: V3_KEY, pageAction: "login" });
  assert.equal(foundRow(found({ p: { kind: "hcaptcha", sitekey: "10000000-ffff-ffff-ffff-000000000001", invisible: true } }), "shop.example").title, "hCaptcha · invisible");
});

test("a found captcha's notes: it may be v3, and it sits in a frame from another site", () => {
  const badge = found({ p: { kind: "recaptcha", sitekey: V3_KEY, version: "v2", enterprise: false, invisible: true }, maybeV3: true });
  assert.equal(foundRow(badge, "shop.example").title, "reCAPTCHA v2 · invisible");
  assert.deepEqual(foundRow(badge, "shop.example").notes, ["Could also be reCAPTCHA v3: the two look the same until the page runs the check."]);
  assert.deepEqual(foundRow(found({ pageUrl: "https://www.pay.example/form?x=1" }), "shop.example").notes, ["In a frame from pay.example. The request names the frame's address."]);
  // The page's own host, or a tab without one: no note.
  assert.deepEqual(foundRow(found(), "").notes, []);
  assert.deepEqual(foundRow(found({ pageUrl: "https://shop.example/other" }), "shop.example").notes, []);
});

test("the finder's words", () => {
  assert.deepEqual(COPY.found, {
    h: "Sitekeys on this page",
    toggle: "Sitekeys",
    copy: "Copy sitekey",
    copied: "Copied",
    request: "Copy as API request",
    requestNote: "The JSON body for POST /v1/tasks/solve, for this captcha.",
  });
  assert.equal(moreFound(1), "and 1 more");
});

test("the page's tile says a captcha was found when the finder has one and nothing was solved", () => {
  assert.deepEqual(statusTile("idle", null, NOW, {}, [found()]), { tone: "idle", label: "Captcha found", detail: "Turnstile" });
  const two = [found(), found({ p: { kind: "recaptcha", sitekey: V3_KEY, version: "v3", invisible: true } }), found({ pageUrl: "https://shop.example/b" })];
  assert.equal(statusTile("idle", null, NOW, {}, two).detail, "Turnstile, reCAPTCHA v3");
  // What happened to a captcha comes first.
  assert.equal(statusTile("solved", status(), NOW, {}, [found()]).label, "Solved");
});

test("a sitekey read from the page's code says so; a reCAPTCHA one names no version and offers no request", () => {
  const turnstile = foundRow(found({ fromCode: true }), "shop.example");
  assert.equal(turnstile.title, "Turnstile");
  assert.deepEqual(turnstile.notes, ["Read from the page's code: the widget is not on the page yet."]);
  assert.equal(JSON.parse(turnstile.request!).type, "turnstile");
  const recaptcha = foundRow(found({ p: { kind: "recaptcha", sitekey: V3_KEY, version: "v2", enterprise: false, invisible: false }, fromCode: true }), "shop.example");
  assert.equal(recaptcha.title, "reCAPTCHA");
  assert.deepEqual(recaptcha.notes, ["Read from the page's code: the widget is not on the page yet. Whether it is v2 or v3 shows once it is."]);
  assert.equal(recaptcha.request, null);
  // The page's tile is about widgets: a sitekey in the code is no captcha on the page.
  assert.equal(statusTile("idle", null, NOW, {}, [found({ fromCode: true })]).label, "No captcha on this page");
  assert.equal(statusTile("idle", null, NOW, {}, [found({ fromCode: true }), found({ pageUrl: "https://shop.example/b" })]).label, "Captcha found");
});

test("Cloudflare's own check in front of a site is named for what it is", () => {
  assert.deepEqual(foundRow(found({ wall: true }), "shop.example").notes, [
    "This is Cloudflare's own check in front of the site, not a captcha on the site's page. The extension does not solve it.",
  ]);
});

// ---- 0.3: Settings, the routing line, a type switched off, the note on the page ----

test("the key's own policy, from the balance's answer: a name shown with a capital, or nothing", () => {
  assert.equal(keyPolicyName("balanced"), "Balanced");
  assert.equal(keyPolicyName("pinned"), "Pinned");
  assert.equal(keyPolicyName(" cheapest "), "Cheapest");
  for (const none of [undefined, null, "", "   ", 5, {}]) assert.equal(keyPolicyName(none), null);
  assert.ok(keyPolicyName("x".repeat(200))!.length <= 30, "a long name is cut");
});

test("which policy is in force: the one chosen or set, else the key's, else just the key's setting", () => {
  assert.equal(policyLabel("cheapest", "Balanced"), "Cheapest");
  assert.equal(policyLabel(null, "Balanced"), "Balanced (key)");
  assert.equal(policyLabel(null, "Pinned"), "Pinned (key)");
  assert.equal(policyLabel(null, null), "Key's setting");
});

test("the footer's routing line: the policy and how many of the six types are on", () => {
  assert.equal(routingLine({ policy: null, types: ["recaptcha_v2", "recaptcha_v2_enterprise", "recaptcha_v3", "recaptcha_v3_enterprise", "hcaptcha", "turnstile"] }, "Balanced"), "Balanced (key) · 6 of 6 types");
  assert.equal(routingLine({ policy: "fastest", types: ["turnstile"] }, null), "Fastest · 1 of 6 types");
});

test("Settings: four policies and six types, each with its words; what config.json sets is locked", () => {
  const rows = settingsRows({ policy: "cheapest", types: ["turnstile"], locked: { policy: true, types: false }, changed: false }, "Balanced");
  assert.deepEqual(rows.policies.map((r) => [r.id, r.name, r.checked, r.locked]), [
    [null, "Key's setting", false, true],
    ["balanced", "Balanced", false, true],
    ["cheapest", "Cheapest", true, true],
    ["fastest", "Fastest", false, true],
  ]);
  assert.equal(rows.policies[0]!.badge, "Balanced");
  assert.match(rows.policies[0]!.note, /Balanced/);
  assert.deepEqual(rows.types.map((r) => [r.id, r.name, r.on, r.locked]), [
    ["recaptcha_v2", "reCAPTCHA v2", false, false],
    ["recaptcha_v2_enterprise", "reCAPTCHA v2 Enterprise", false, false],
    ["recaptcha_v3", "reCAPTCHA v3", false, false],
    ["recaptcha_v3_enterprise", "reCAPTCHA v3 Enterprise", false, false],
    ["hcaptcha", "hCaptcha", false, false],
    ["turnstile", "Cloudflare Turnstile", true, false],
  ]);
  for (const r of rows.types) {
    assert.match(r.icon, /^icons\/type-(recaptcha|hcaptcha|turnstile)\.png$/);
    assert.ok(r.note.length > 0);
  }
  const unknownKey = settingsRows({ policy: null, types: [], locked: { policy: false, types: false }, changed: false }, null);
  assert.equal(unknownKey.policies[0]!.badge, null);
  assert.equal(unknownKey.policies[0]!.checked, true);
  assert.match(COPY.settings.locked("policy"), /config\.json/);
});

test("a captcha found whose type is switched off: its own screen, nothing sent, nothing charged", () => {
  assert.equal(viewOf({ ...base, status: status({ state: "skipped", taskId: null, provider: null, cost: null }) }), "skipped");
  const tile = statusTile("skipped", status({ state: "skipped", type: "hcaptcha" }), NOW);
  assert.equal(tile.label, "Found, not solved");
  assert.equal(tile.tone, "idle");
  assert.equal(skippedText("hcaptcha", false), "hCaptcha is switched off in Settings. Nothing was sent or charged.");
  assert.equal(skippedText("turnstile", true), "Turnstile is switched off in config.json. Nothing was sent or charged.");
});

test("the note on the page: solving, solved with the solver's name and the time, not solved with why", () => {
  const d = { type: "turnstile" as const, taskId: "tsk_1", provider: "fakeprovider", cost: "0.0012", ms: 2140, error: null };
  assert.deepEqual(noteWords("solving", { ...d, provider: null, cost: null, ms: null, taskId: null }, {}), { tone: "warn", title: "Solving captcha…", sub: "Turnstile · SafeConduct" });
  assert.deepEqual(noteWords("solved", d, { fakeprovider: "Fake Provider" }), { tone: "good", title: "Captcha solved", sub: "Turnstile · Fake Provider · 2.1 s" });
  const bal = noteWords("failed", { ...d, taskId: null, provider: null, cost: null, error: { code: "INSUFFICIENT_BALANCE", message: "" } }, {});
  assert.equal(bal?.tone, "bad");
  assert.equal(bal?.title, "Captcha not solved");
  assert.match(bal!.sub, /balance is too low/);
  assert.equal(noteWords("detected", d, {}), null, "found is not worth a note");
  assert.equal(noteWords("failed", { ...d, taskId: null, error: { code: "INVALID_SITEKEY", message: "" } }, {}), null, "nothing was tried");
  assert.equal(noteWords("failed", { ...d, taskId: null, error: { code: "ABANDONED", message: "" } }, {}), null);
  assert.ok(!JSON.stringify(noteWords("solved", d, {})).includes("0.0012"), "no price on the site's page");
});

test("the balance's answer may name the key's policy", () => {
  assert.equal(balanceText({ ok: true, balance: "12.5", currency: "USD", policy: "balanced" }, "connection").value, "$12.50");
});
