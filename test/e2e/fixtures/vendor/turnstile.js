// Test stand-in for Turnstile's loader (https://challenges.cloudflare.com/turnstile/v0/api.js). See README.md.
(function () {
  var url = new URL(document.currentScript.src);
  var explicit = url.searchParams.get("render") === "explicit";
  var onload = url.searchParams.get("onload");
  var log = (window.__vendorCalls = window.__vendorCalls || []);
  var widgets = {};
  var count = 0;

  function elementOf(container) {
    return typeof container === "string" ? document.querySelector(container) : container;
  }
  function find(idOrContainer) {
    if (idOrContainer === undefined) return widgets[Object.keys(widgets)[0]];
    if (widgets[idOrContainer]) return widgets[idOrContainer];
    var el = elementOf(idOrContainer);
    return Object.values(widgets).find(function (w) { return w.el === el; });
  }

  function render(container, params) {
    var el = elementOf(container);
    params = params || {};
    var id = "cf-chl-widget-" + Math.random().toString(36).slice(2, 7);
    var sitekey = params.sitekey || el.dataset.sitekey;
    // Like the real widget: the frame sits in a closed shadow root, the response field beside it.
    var host = document.createElement("div");
    var frame = document.createElement("iframe");
    frame.title = "Widget containing a Cloudflare security challenge";
    frame.src =
      "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/t" + ++count + "/" +
      encodeURIComponent(sitekey) + "/auto/fbE/new/normal/auto/";
    host.attachShadow({ mode: "closed" }).appendChild(frame);
    var field = document.createElement("input");
    field.type = "hidden";
    field.name = params["response-field-name"] || el.dataset.responseFieldName || "cf-turnstile-response";
    field.id = id + "_response";
    el.replaceChildren(host, field);
    widgets[id] = { el: el, field: field, callback: params.callback || el.dataset.callback };
    return id;
  }

  window.turnstile = {
    ready: function (cb) {
      cb();
    },
    render: function (container, params) {
      log.push("render");
      return render(container, params);
    },
    execute: function () {
      log.push("execute");
    },
    getResponse: function (idOrContainer) {
      var w = find(idOrContainer);
      return w ? w.field.value || undefined : undefined;
    },
    reset: function (idOrContainer) {
      log.push("reset");
      var w = find(idOrContainer);
      if (w) w.field.value = "";
    },
    remove: function () {},
    isExpired: function () {
      return false;
    },
  };

  function auto() {
    if (!explicit) document.querySelectorAll(".cf-turnstile").forEach(function (el) { render(el); });
    if (onload && typeof window[onload] === "function") window[onload]();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto);
  else setTimeout(auto, 0);
})();
