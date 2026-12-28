// Test stand-in for hCaptcha's loader (https://js.hcaptcha.com/1/api.js). See README.md.
(function () {
  var url = new URL(document.currentScript.src);
  var explicit = url.searchParams.get("render") === "explicit";
  var onload = url.searchParams.get("onload");
  // reCAPTCHA compatibility, on unless the page says recaptchacompat=off: class="g-recaptcha"
  // markup is rendered too, and `grecaptcha` is another name for `hcaptcha`.
  var compat = url.searchParams.get("recaptchacompat") !== "off";
  var log = (window.__vendorCalls = window.__vendorCalls || []);
  var widgets = {};
  var order = [];

  function find(id) {
    return widgets[id === undefined ? order[0] : id];
  }

  window.hcaptcha = {
    render: function (container, params) {
      log.push("render");
      return render(container, params);
    },
    execute: function (id, options) {
      if (id && typeof id === "object") {
        options = id;
        id = undefined;
      }
      log.push("execute");
      // The real widget would open its challenge; the stand-in answers as if a person had passed it.
      if (options && options.async) return Promise.resolve({ response: "vendor-hcaptcha-token", key: "vendor-key" });
      return undefined;
    },
    getResponse: function (id) {
      var w = find(id);
      return w ? w.fields[0].value : "";
    },
    getRespKey: function () {
      return "";
    },
    reset: function (id) {
      log.push("reset");
      var w = find(id);
      if (w) w.fields.forEach(function (f) { f.value = ""; });
    },
    remove: function () {},
  };

  if (compat) window.grecaptcha = window.hcaptcha;

  function render(container, params) {
    var el = typeof container === "string" ? document.getElementById(container) : container;
    params = params || {};
    var id = "0" + Math.random().toString(36).slice(2, 12);
    var sitekey = params.sitekey || el.dataset.sitekey;
    var size = params.size || el.dataset.size || "normal";
    var frame = document.createElement("iframe");
    frame.title = "Widget containing checkbox for hCaptcha security challenge";
    frame.dataset.hcaptchaWidgetId = id;
    frame.src =
      "https://newassets.hcaptcha.com/captcha/v1/0000test/static/hcaptcha.html#frame=checkbox&id=" + id +
      "&host=" + location.hostname + "&sentry=true&reportapi=https%3A%2F%2Faccounts.hcaptcha.com&recaptchacompat=true&custom=false&hl=en&tplinks=on&sitekey=" +
      encodeURIComponent(sitekey) + "&theme=light&size=" + size;
    var fields = ["h-captcha-response", "g-recaptcha-response"].map(function (name) {
      var field = document.createElement("textarea");
      field.id = name + "-" + id;
      field.name = name;
      field.style.display = "none";
      return field;
    });
    el.replaceChildren(frame, fields[0], fields[1]);
    widgets[id] = { el: el, fields: fields, callback: params.callback || el.dataset.callback };
    order.push(id);
    return id;
  }

  function auto() {
    if (!explicit) document.querySelectorAll(compat ? ".h-captcha, .g-recaptcha" : ".h-captcha").forEach(function (el) { render(el); });
    if (onload && typeof window[onload] === "function") window[onload]();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto);
  else setTimeout(auto, 0);
})();
