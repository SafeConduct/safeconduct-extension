import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanFound, isChallengePage, keysInText, mergeEvidence, paramsFromScriptUrl, paramsFromUrl, sameOnce, type FoundCaptcha } from "../../src/shared/find.ts";
import type { WidgetParams } from "../../src/shared/detect.ts";

const V2 = "6LcTEST-v2-checkboxxxxxxxxxxxxxxxxxxxxxx";
const V3 = "6LcTEST-v3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const HC = "10000000-ffff-ffff-ffff-000000000001";
const TS = "0x4AAAAAAATESTexplicit";
const PAGE = "https://shop.example/login";

const frame = (key: string, size = "normal", path = "api2"): WidgetParams => ({
  kind: "recaptcha", sitekey: key, version: "v2", enterprise: path === "enterprise", invisible: size === "invisible",
});

// ---- what a script's address says -----------------------------------------------------

test("reCAPTCHA's loader with render=<sitekey> is a v3 key; Enterprise by the script's name", () => {
  assert.deepEqual(paramsFromScriptUrl(`https://www.google.com/recaptcha/api.js?render=${V3}`), {
    kind: "recaptcha", sitekey: V3, version: "v3", enterprise: false, invisible: true,
  });
  assert.deepEqual(paramsFromScriptUrl(`https://www.recaptcha.net/recaptcha/enterprise.js?onload=cb&render=${V3}&badge=bottomleft`), {
    kind: "recaptcha", sitekey: V3, version: "v3", enterprise: true, invisible: true,
  });
});

test("a loader that names no sitekey, or another site's script, says nothing", () => {
  for (const src of [
    "https://www.google.com/recaptcha/api.js",
    "https://www.google.com/recaptcha/api.js?render=explicit&onload=onLoad",
    "https://www.google.com/recaptcha/api.js?render=YOUR_SITE_KEY",
    `https://www.google.com.evil.test/recaptcha/api.js?render=${V3}`,
    `https://example.com/recaptcha/api.js?render=${V3}`,
    `http://www.google.com/recaptcha/api.js?render=${V3}`,
    `https://www.google.com/recaptcha/releases/abc/recaptcha__en.js?render=${V3}`,
    "",
    "nonsense",
  ]) {
    assert.equal(paramsFromScriptUrl(src), null, src);
  }
});

test("any address the page loaded: a widget's frame or the v3 loader", () => {
  assert.deepEqual(paramsFromUrl(`https://www.google.com/recaptcha/enterprise/anchor?ar=1&k=${V2}&size=invisible`), frame(V2, "invisible", "enterprise"));
  assert.deepEqual(paramsFromUrl(`https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x1/${TS}/auto/fbE/new/normal/auto/`), {
    kind: "turnstile", sitekey: TS,
  });
  assert.equal(paramsFromUrl(`https://www.google.com/recaptcha/api.js?render=${V3}`)?.version, "v3");
  assert.equal(paramsFromUrl("https://shop.example/app.js"), null);
});

// ---- one captcha from everything that points at it --------------------------------------

test("a checkbox found by its markup and by its frame is one captcha", () => {
  const found = mergeEvidence(
    [{ p: { kind: "recaptcha", sitekey: V2, version: "v2", enterprise: false, invisible: false, callbackName: "onToken" } }, { p: frame(V2) }],
    PAGE,
  );
  assert.deepEqual(found, [{ p: { kind: "recaptcha", sitekey: V2, version: "v2", enterprise: false, invisible: false }, pageUrl: PAGE }]);
});

test("v3 wins: the badge's frame looks like v2 invisible, the loader's address says v3", () => {
  const found = mergeEvidence([{ p: frame(V3, "invisible") }, { p: paramsFromScriptUrl(`https://www.google.com/recaptcha/api.js?render=${V3}`)! }], PAGE);
  assert.deepEqual(found, [{ p: { kind: "recaptcha", sitekey: V3, version: "v3", enterprise: false, invisible: true }, pageUrl: PAGE }]);
});

test("the action comes from what the page was seen running, whatever else was found first", () => {
  const found = mergeEvidence(
    [
      { p: frame(V3, "invisible", "enterprise") },
      { p: { kind: "recaptcha", sitekey: V3, version: "v3", enterprise: true, invisible: true, action: "login" }, ran: true },
    ],
    PAGE,
  );
  assert.deepEqual(found, [{ p: { kind: "recaptcha", sitekey: V3, version: "v3", enterprise: true, invisible: true, action: "login" }, pageUrl: PAGE }]);
});

test("Enterprise when anything says so", () => {
  const [one] = mergeEvidence([{ p: frame(V2) }, { p: frame(V2, "normal", "enterprise") }], PAGE);
  assert.equal(one!.p.enterprise, true);
});

test("an invisible reCAPTCHA that was not seen running may be v3: it says so", () => {
  const [badge] = mergeEvidence([{ p: frame(V2, "invisible") }], PAGE);
  assert.equal(badge!.maybeV3, true);
  // Seen running without an action: v2 invisible, for certain.
  const [ran] = mergeEvidence([{ p: frame(V2, "invisible") }, { p: frame(V2, "invisible"), ran: true }], PAGE);
  assert.equal(ran!.maybeV3, undefined);
  // A checkbox, a v3 key, another vendor: no doubt to tell.
  for (const p of [frame(V2), { ...frame(V3, "invisible"), version: "v3" as const }, { kind: "hcaptcha" as const, sitekey: HC, invisible: true }]) {
    assert.equal(mergeEvidence([{ p }], PAGE)[0]!.maybeV3, undefined);
  }
});

test("Turnstile keeps its action and cData; what only the solving needs is left out", () => {
  const found = mergeEvidence(
    [{ p: { kind: "turnstile", sitekey: TS } }, { p: { kind: "turnstile", sitekey: TS, action: "login", cdata: "order-7", callbackName: "cb", fieldName: "f" } }],
    PAGE,
  );
  assert.deepEqual(found, [{ p: { kind: "turnstile", sitekey: TS, action: "login", cdata: "order-7" }, pageUrl: PAGE }]);
});

test("the sitekey decides whose captcha it is; a sitekey that cannot be one is not listed", () => {
  // hCaptcha in reCAPTCHA-compatible markup.
  const found = mergeEvidence(
    [{ p: { kind: "recaptcha", sitekey: HC, version: "v2", enterprise: false, invisible: false } }, { p: { kind: "turnstile", sitekey: "YOUR_SITE_KEY" } }],
    PAGE,
  );
  assert.deepEqual(found, [{ p: { kind: "hcaptcha", sitekey: HC, invisible: false }, pageUrl: PAGE }]);
});

test("several captchas stay apart, in the order they were found", () => {
  const found = mergeEvidence([{ p: frame(V2) }, { p: { kind: "turnstile", sitekey: TS } }, { p: { kind: "hcaptcha", sitekey: HC } }, { p: frame(V2) }], PAGE);
  assert.deepEqual(found.map((c) => c.p.kind), ["recaptcha", "turnstile", "hcaptcha"]);
  assert.deepEqual(mergeEvidence([], PAGE), []);
});

// ---- what the popup takes from the frames -----------------------------------------------

const cap = (over: Partial<FoundCaptcha> = {}): FoundCaptcha => ({ p: { kind: "turnstile", sitekey: TS }, pageUrl: PAGE, ...over });

test("the same captcha on the same page is listed once; on another page (a frame) once more", () => {
  const inFrame = cap({ pageUrl: "https://pay.example/form" });
  assert.deepEqual(sameOnce([cap(), cap(), inFrame, cap({ p: { kind: "hcaptcha", sitekey: HC } })]), [cap(), inFrame, cap({ p: { kind: "hcaptcha", sitekey: HC } })]);
});

test("a frame's answer is read as data: only whole captchas with a real sitekey are kept", () => {
  assert.deepEqual(cleanFound([cap(), { p: { kind: "recaptcha", sitekey: V3, version: "v3", enterprise: true, invisible: true, action: "login" }, pageUrl: PAGE, maybeV3: false }]), [
    cap(),
    { p: { kind: "recaptcha", sitekey: V3, version: "v3", enterprise: true, invisible: true, action: "login" }, pageUrl: PAGE },
  ]);
  for (const junk of [null, "text", {}, [null], [{ p: null, pageUrl: PAGE }], [{ p: { kind: "turnstile", sitekey: "YOUR_SITE_KEY" }, pageUrl: PAGE }], [{ p: { kind: "turnstile", sitekey: TS } }]]) {
    assert.deepEqual(cleanFound(junk), [], JSON.stringify(junk));
  }
  // The vendor is the sitekey's, and an unknown field goes no further.
  assert.deepEqual(cleanFound([{ p: { kind: "recaptcha", sitekey: TS, html: "<b>x</b>" }, pageUrl: PAGE, extra: 1 }]), [cap()]);
  // A long text is cut, not shown whole.
  assert.equal(cleanFound([cap({ p: { kind: "turnstile", sitekey: TS, action: "a".repeat(5000) } })])[0]!.p.action!.length, 200);
  assert.equal(cleanFound(Array.from({ length: 80 }, (_, i) => cap({ pageUrl: `${PAGE}?${i}` }))).length, 20);
});

// ---- sitekeys that are only written in the page's code -----------------------------------

test("sitekeys in a page's code: reCAPTCHA's and Turnstile's shapes, each once, in the order they stand", () => {
  const html = `<meta name="recaptcha_site_key" content="${V3}">
    <script>const SITE_KEY = "${TS}"; window.cfg = {"recaptchaSiteKey":"${V3}","other":"${V2}"};</script>`;
  assert.deepEqual(keysInText(html), [
    { p: { kind: "recaptcha", sitekey: V3 }, text: true },
    { p: { kind: "turnstile", sitekey: TS }, text: true },
    { p: { kind: "recaptcha", sitekey: V2 }, text: true },
  ]);
});

test("text that only looks a little like a sitekey is left alone", () => {
  for (const text of [
    "",
    "6Lc-too-short",
    `x${V3}`, // inside a longer word
    `${V3}xyz`,
    "0x4AAAAAAA", // the prefix alone
    "0x4f3a9c0012ab45cd67ef8901", // a hexadecimal number, not Cloudflare's prefix
    HC, // a UUID says nothing by itself: every page has some
    "YOUR_SITE_KEY",
  ]) {
    assert.deepEqual(keysInText(text), [], text);
  }
  // A page full of them is cut at ten.
  const many = Array.from({ length: 30 }, (_, i) => `"0x4AAAAAAATESTmany${String(i).padStart(4, "0")}"`).join(",");
  assert.equal(keysInText(many).length, 10);
});

test("a sitekey found only in the code is listed as that; a widget with the same sitekey is a widget", () => {
  const found = mergeEvidence([...keysInText(`"${TS}" "${V3}"`)], PAGE);
  assert.deepEqual(found, [
    { p: { kind: "turnstile", sitekey: TS }, pageUrl: PAGE, fromCode: true },
    // Which reCAPTCHA it is cannot be told from the key: v2 stands in, and the popup does not say it.
    { p: { kind: "recaptcha", sitekey: V3, version: "v2", enterprise: false, invisible: false }, pageUrl: PAGE, fromCode: true },
  ]);
  const widget = mergeEvidence([...keysInText(`"${V3}"`), { p: paramsFromScriptUrl(`https://www.google.com/recaptcha/api.js?render=${V3}`)! }], PAGE);
  assert.deepEqual(widget, [{ p: { kind: "recaptcha", sitekey: V3, version: "v3", enterprise: false, invisible: true }, pageUrl: PAGE }]);
});

test("Cloudflare's own check in front of a site is known by its script", () => {
  assert.equal(isChallengePage(["https://shop.example/cdn-cgi/challenge-platform/h/g/orchestrate/chl_page/v1?ray=8f00abc"]), true);
  assert.equal(isChallengePage(["https://shop.example/app.js", "https://challenges.cloudflare.com/turnstile/v0/api.js", "nonsense"]), false);
  assert.equal(isChallengePage([]), false);
});

test("a frame's answer keeps what it says about a captcha: only in the code, or Cloudflare's own check", () => {
  assert.deepEqual(cleanFound([cap({ fromCode: true }), cap({ pageUrl: `${PAGE}?2`, wall: true })]), [cap({ fromCode: true }), cap({ pageUrl: `${PAGE}?2`, wall: true })]);
  assert.deepEqual(cleanFound([{ ...cap(), fromCode: "yes", wall: 1 }]), [cap()]);
  assert.deepEqual(cleanFound([{ p: { kind: "recaptcha", sitekey: V3, version: "v3" }, pageUrl: PAGE, fromCode: true }]), [
    { p: { kind: "recaptcha", sitekey: V3, version: "v2", enterprise: false, invisible: false }, pageUrl: PAGE, fromCode: true },
  ]);
});
