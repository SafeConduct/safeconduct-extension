import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyWidget,
  isEnterpriseScript,
  paramsFromDataset,
  paramsFromRender,
  parseCaptchaFrameUrl,
  sitekeyKind,
  taskType,
  widgetKey,
} from "../../src/shared/detect.ts";

test("reCAPTCHA anchor frame: sitekey and size from the query", () => {
  assert.deepEqual(
    parseCaptchaFrameUrl("https://www.google.com/recaptcha/api2/anchor?ar=1&k=6LcSITEKEY&co=aHR0cHM6&hl=en&size=normal&cb=x"),
    { kind: "recaptcha", sitekey: "6LcSITEKEY", version: "v2", enterprise: false, invisible: false },
  );
  assert.deepEqual(
    parseCaptchaFrameUrl("https://www.recaptcha.net/recaptcha/enterprise/anchor?k=6LcENT&size=invisible"),
    { kind: "recaptcha", sitekey: "6LcENT", version: "v2", enterprise: true, invisible: true },
  );
});

test("reCAPTCHA frames that are not the widget are ignored", () => {
  assert.equal(parseCaptchaFrameUrl("https://www.google.com/recaptcha/api2/bframe?k=6LcSITEKEY"), null);
  assert.equal(parseCaptchaFrameUrl("https://www.google.com/recaptcha/api2/anchor?size=normal"), null);
  assert.equal(parseCaptchaFrameUrl("https://www.google.com.evil.test/recaptcha/api2/anchor?k=6Lc"), null);
  assert.equal(parseCaptchaFrameUrl("https://example.com/recaptcha/api2/anchor?k=6Lc"), null);
});

test("hCaptcha checkbox frame: sitekey and size from the fragment", () => {
  assert.deepEqual(
    parseCaptchaFrameUrl(
      "https://newassets.hcaptcha.com/captcha/v1/abc123/static/hcaptcha.html#frame=checkbox&id=0abc&host=example.com&sitekey=10000000-ffff-ffff-ffff-000000000001&theme=light&size=normal",
    ),
    { kind: "hcaptcha", sitekey: "10000000-ffff-ffff-ffff-000000000001", invisible: false },
  );
  assert.deepEqual(
    parseCaptchaFrameUrl("https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=checkbox&sitekey=abc&size=invisible"),
    { kind: "hcaptcha", sitekey: "abc", invisible: true },
  );
  assert.equal(
    parseCaptchaFrameUrl("https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html#frame=challenge&sitekey=abc"),
    null,
  );
});

test("Turnstile frame: the sitekey is a path segment", () => {
  assert.deepEqual(
    parseCaptchaFrameUrl(
      "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/abcde/0x4AAAAAAAExample/auto/fbE/new/normal/auto/",
    ),
    { kind: "turnstile", sitekey: "0x4AAAAAAAExample" },
  );
  assert.equal(parseCaptchaFrameUrl("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"), null);
});

test("other URLs are not captcha frames", () => {
  for (const url of ["", "about:blank", "nonsense", "https://example.com/?k=6Lc&sitekey=abc"]) {
    assert.equal(parseCaptchaFrameUrl(url), null, url);
  }
});

test("declarative reCAPTCHA: data attributes", () => {
  assert.deepEqual(paramsFromDataset("recaptcha", { sitekey: "6LcA", callback: "onSolved" }, "DIV"), {
    kind: "recaptcha",
    sitekey: "6LcA",
    version: "v2",
    enterprise: false,
    invisible: false,
    callbackName: "onSolved",
  });
  assert.equal(paramsFromDataset("recaptcha", { sitekey: "6LcA", size: "invisible" }, "DIV")?.invisible, true);
  assert.equal(paramsFromDataset("recaptcha", { sitekey: "  " }, "DIV"), null);
  assert.equal(paramsFromDataset("recaptcha", {}, "DIV"), null);
});

test("declarative reCAPTCHA on a button is invisible; with data-action it is v3", () => {
  const v2 = paramsFromDataset("recaptcha", { sitekey: "6LcA", callback: "onSubmit" }, "BUTTON");
  assert.equal(v2?.invisible, true);
  assert.equal(v2?.version, "v2");
  const v3 = paramsFromDataset("recaptcha", { sitekey: "6LcA", callback: "onSubmit", action: "submit" }, "BUTTON");
  assert.equal(v3?.version, "v3");
  assert.equal(v3?.action, "submit");
  assert.equal(v3?.invisible, true);
});

test("declarative reCAPTCHA Enterprise carries data-s", () => {
  const p = paramsFromDataset("recaptcha", { sitekey: "6LcA", s: "opaque" }, "DIV", true);
  assert.equal(p?.enterprise, true);
  assert.equal(p?.s, "opaque");
});

test("declarative hCaptcha and Turnstile", () => {
  assert.deepEqual(paramsFromDataset("hcaptcha", { sitekey: "abc", callback: "done", size: "invisible" }, "DIV"), {
    kind: "hcaptcha",
    sitekey: "abc",
    invisible: true,
    callbackName: "done",
  });
  assert.deepEqual(
    paramsFromDataset(
      "turnstile",
      { sitekey: "0x4A", callback: "done", action: "login", cdata: "order-7", responseFieldName: "cf-token" },
      "DIV",
    ),
    { kind: "turnstile", sitekey: "0x4A", invisible: false, callbackName: "done", action: "login", cdata: "order-7", fieldName: "cf-token" },
  );
  assert.equal(paramsFromDataset("turnstile", { sitekey: "0x4A", execution: "execute" }, "DIV")?.invisible, true);
});

test("explicit render: the options object, with the element's data attributes underneath", () => {
  const cb = () => {};
  assert.deepEqual(paramsFromRender("recaptcha", { sitekey: "6LcA", callback: cb, size: "invisible" }, {}, false), {
    kind: "recaptcha",
    sitekey: "6LcA",
    version: "v2",
    enterprise: false,
    invisible: true,
  });
  assert.equal(paramsFromRender("recaptcha", undefined, { sitekey: "6LcFromData" }, true)?.sitekey, "6LcFromData");
  assert.equal(paramsFromRender("recaptcha", undefined, { sitekey: "6LcFromData" }, true)?.enterprise, true);
  assert.equal(paramsFromRender("recaptcha", { sitekey: "6LcA", callback: "named" }, {}, false)?.callbackName, "named");
  assert.equal(paramsFromRender("recaptcha", { theme: "dark" }, {}, false), null);
  assert.deepEqual(
    paramsFromRender("turnstile", { sitekey: "0x4A", action: "login", cData: "c1", "response-field-name": "tok", execution: "execute" }, {}, false),
    { kind: "turnstile", sitekey: "0x4A", invisible: true, action: "login", cdata: "c1", fieldName: "tok" },
  );
  assert.deepEqual(paramsFromRender("hcaptcha", { sitekey: "abc" }, { size: "invisible" }, false), {
    kind: "hcaptcha",
    sitekey: "abc",
    invisible: true,
  });
});

test("task type: v2 or v3, Enterprise or not", () => {
  assert.equal(taskType({ kind: "recaptcha", sitekey: "k" }), "recaptcha_v2");
  assert.equal(taskType({ kind: "recaptcha", sitekey: "k", version: "v2", enterprise: true }), "recaptcha_v2_enterprise");
  assert.equal(taskType({ kind: "recaptcha", sitekey: "k", version: "v3" }), "recaptcha_v3");
  assert.equal(taskType({ kind: "recaptcha", sitekey: "k", version: "v3", enterprise: true }), "recaptcha_v3_enterprise");
  assert.equal(taskType({ kind: "hcaptcha", sitekey: "k", enterprise: true }), "hcaptcha");
  assert.equal(taskType({ kind: "turnstile", sitekey: "k" }), "turnstile");
});

test("Enterprise loader URLs", () => {
  assert.equal(isEnterpriseScript("https://www.google.com/recaptcha/enterprise.js?render=6Lc"), true);
  assert.equal(isEnterpriseScript("https://www.recaptcha.net/recaptcha/enterprise.js"), true);
  assert.equal(isEnterpriseScript("https://www.google.com/recaptcha/api.js"), false);
  assert.equal(isEnterpriseScript("https://example.com/recaptcha/enterprise.js"), false);
  assert.equal(isEnterpriseScript("nonsense"), false);
});

test("widgetKey: the same widget found twice has the same key", () => {
  const a = widgetKey({ kind: "recaptcha", sitekey: "k", version: "v2", invisible: false });
  assert.equal(a, widgetKey({ kind: "recaptcha", sitekey: "k", enterprise: false, callbackName: "x" }));
  assert.notEqual(a, widgetKey({ kind: "recaptcha", sitekey: "k", version: "v3" }));
  assert.notEqual(a, widgetKey({ kind: "recaptcha", sitekey: "other" }));
  assert.notEqual(a, widgetKey({ kind: "hcaptcha", sitekey: "k" }));
  assert.notEqual(
    widgetKey({ kind: "turnstile", sitekey: "k", action: "login" }),
    widgetKey({ kind: "turnstile", sitekey: "k", action: "signup" }),
  );
});

const RECAPTCHA_KEY = "6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI"; // shaped like Google's published test key
const HCAPTCHA_KEY = "10000000-ffff-ffff-ffff-000000000001"; // hCaptcha's published test key
const TURNSTILE_KEY = "1x00000000000000000000AA"; // Cloudflare's published test key

test("a sitekey's shape names its vendor", () => {
  assert.equal(sitekeyKind(RECAPTCHA_KEY), "recaptcha");
  assert.equal(sitekeyKind("6Lc" + "a-_9".repeat(9) + "Z"), "recaptcha");
  assert.equal(sitekeyKind(HCAPTCHA_KEY), "hcaptcha");
  assert.equal(sitekeyKind("4C672D35-0701-42B2-88C3-78380B0DB560"), "hcaptcha");
  assert.equal(sitekeyKind(TURNSTILE_KEY), "turnstile");
  assert.equal(sitekeyKind("0x4AAAAAAADnPIDROrmt1Wwj"), "turnstile");
  assert.equal(sitekeyKind("2x00000000000000000000AB"), "turnstile");
  assert.equal(sitekeyKind("3x00000000000000000000FF"), "turnstile");
  assert.equal(sitekeyKind(` ${HCAPTCHA_KEY} `), "hcaptcha", "spaces around a key are the markup's, not the key's");
});

test("what cannot be a sitekey has no vendor", () => {
  for (const bad of [
    "",
    "   ",
    "{{ hcaptcha_site_key }}",
    "{{hcaptcha_sitekey}}",
    "<%= sitekey %>",
    "${SITE_KEY}",
    "YOUR_SITE_KEY",
    "undefined",
    "null",
    "6Lc-too-short",
    "6Lc" + "x".repeat(38), // 41 characters
    "7Lc" + "x".repeat(37),
    "6Lc" + "x".repeat(36) + "!",
    "10000000-ffff-ffff-ffff-00000000000", // one digit short
    "10000000-ffff-ffff-ffff-00000000000g",
    "0x4A",
    "4x00000000000000000000AA",
    "two words",
  ]) {
    assert.equal(sitekeyKind(bad), null, JSON.stringify(bad));
  }
});

test("classifyWidget: a widget whose key agrees with its markup is kept as it is", () => {
  const p = { kind: "recaptcha", sitekey: RECAPTCHA_KEY, version: "v3", enterprise: true, invisible: true, action: "login" } as const;
  assert.deepEqual(classifyWidget(p), p);
  assert.deepEqual(classifyWidget({ kind: "turnstile", sitekey: ` ${TURNSTILE_KEY}`, cdata: "c" }), { kind: "turnstile", sitekey: TURNSTILE_KEY, cdata: "c" });
});

test("classifyWidget: hCaptcha in reCAPTCHA's clothes (its compatibility mode) is hCaptcha", () => {
  // class="g-recaptcha" markup, or a call through the grecaptcha alias, with an hCaptcha key.
  assert.deepEqual(
    classifyWidget({ kind: "recaptcha", sitekey: HCAPTCHA_KEY, version: "v2", enterprise: false, invisible: false, callbackName: "onSolved" }),
    { kind: "hcaptcha", sitekey: HCAPTCHA_KEY, invisible: false, callbackName: "onSolved" },
  );
  assert.equal(taskType(classifyWidget({ kind: "recaptcha", sitekey: HCAPTCHA_KEY, version: "v3", action: "x", invisible: true })!), "hcaptcha");
  assert.equal(
    widgetKey(classifyWidget({ kind: "recaptcha", sitekey: HCAPTCHA_KEY, version: "v2" })!),
    widgetKey(classifyWidget({ kind: "hcaptcha", sitekey: HCAPTCHA_KEY })!),
    "one widget seen under both names is one widget",
  );
});

test("classifyWidget: the key decides in every direction, and vendor-only fields do not travel", () => {
  assert.deepEqual(classifyWidget({ kind: "hcaptcha", sitekey: RECAPTCHA_KEY, invisible: true, callbackName: "cb" }), {
    kind: "recaptcha",
    sitekey: RECAPTCHA_KEY,
    version: "v2",
    enterprise: false,
    invisible: true,
    callbackName: "cb",
  });
  assert.deepEqual(
    classifyWidget({ kind: "recaptcha", sitekey: TURNSTILE_KEY, version: "v2", enterprise: true, s: "opaque", invisible: false, callbackName: "cb" }),
    { kind: "turnstile", sitekey: TURNSTILE_KEY, invisible: false, callbackName: "cb" },
  );
  assert.deepEqual(classifyWidget({ kind: "turnstile", sitekey: HCAPTCHA_KEY, action: "login", cdata: "c", fieldName: "f" }), {
    kind: "hcaptcha",
    sitekey: HCAPTCHA_KEY,
  });
});

test("classifyWidget: no widget for a sitekey that cannot be one", () => {
  assert.equal(classifyWidget({ kind: "hcaptcha", sitekey: "{{ hcaptcha_site_key }}" }), null);
  assert.equal(classifyWidget({ kind: "recaptcha", sitekey: "6Lc-too-short", version: "v3" }), null);
});

test("Turnstile frames of the test keys (1x, 2x, 3x) are recognised too", () => {
  assert.deepEqual(
    parseCaptchaFrameUrl("https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/if/ov2/av0/rcv/abc/1x00000000000000000000AA/light/fbE/new/normal/auto/"),
    { kind: "turnstile", sitekey: "1x00000000000000000000AA" },
  );
});
