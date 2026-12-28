// Test stand-in for reCAPTCHA's loader (api.js and enterprise.js). See README.md.
(function () {
  var url = new URL(document.currentScript.src);
  var enterprise = /\/enterprise\.js$/.test(url.pathname);
  var renderParam = url.searchParams.get("render"); // null, "explicit", or a v3 sitekey
  var onload = url.searchParams.get("onload");
  var log = (window.__vendorCalls = window.__vendorCalls || []);

  // Like the real loader: the object exists at once with ready(); the rest arrives a moment later.
  var root = (window.grecaptcha = window.grecaptcha || {});
  var api = enterprise ? (root.enterprise = root.enterprise || {}) : root;
  var queue = [];
  api.ready = function (cb) {
    queue.push(cb);
  };

  var widgets = [];

  function render(container, params) {
    var el = typeof container === "string" ? document.getElementById(container) : container;
    params = params || {};
    var w = {
      el: el,
      sitekey: params.sitekey || el.dataset.sitekey,
      size: params.size || el.dataset.size || "normal",
      callback: params.callback || el.dataset.callback,
      field: null,
    };
    if (el.tagName === "BUTTON") {
      // Bound to a button: a click starts the check.
      w.size = "invisible";
      el.addEventListener("click", function (e) {
        e.preventDefault();
        challenge(w);
      });
    } else {
      var frame = document.createElement("iframe");
      frame.title = "reCAPTCHA";
      frame.width = w.size === "invisible" ? "256" : "304";
      frame.height = w.size === "invisible" ? "60" : "78";
      frame.src =
        "https://www.google.com/recaptcha/" + (enterprise ? "enterprise" : "api2") + "/anchor?ar=1&k=" +
        encodeURIComponent(w.sitekey) + "&co=" + btoa(location.origin) + "&hl=en&v=test&size=" + w.size + "&cb=abc123";
      var inner = document.createElement("div");
      inner.appendChild(frame);
      var outer = document.createElement("div");
      outer.appendChild(inner);
      w.field = document.createElement("textarea");
      w.field.id = "g-recaptcha-response" + (widgets.length ? "-" + widgets.length : "");
      w.field.name = "g-recaptcha-response";
      w.field.className = "g-recaptcha-response";
      w.field.style.display = "none";
      outer.appendChild(w.field);
      el.replaceChildren(outer);
    }
    widgets.push(w);
    return widgets.length - 1;
  }

  // The real widget would now show its challenge to a person. Nobody answers here.
  function challenge(w) {
    log.push("challenge:" + w.sitekey);
  }

  setTimeout(function () {
    api.render = function (container, params) {
      log.push("render");
      return render(container, params);
    };
    api.execute = function (a, b) {
      if (typeof a === "string") {
        log.push("execute:v3:" + a + ":" + ((b && b.action) || ""));
        return Promise.resolve("vendor-recaptcha-v3-token");
      }
      log.push("execute:widget");
      challenge(widgets[a || 0]);
      return Promise.resolve(null);
    };
    api.getResponse = function (id) {
      var w = widgets[id || 0];
      return w && w.field ? w.field.value : "";
    };
    api.reset = function (id) {
      log.push("reset");
      var w = widgets[id || 0];
      if (w && w.field) w.field.value = "";
    };
    api.ready = function (cb) {
      cb();
    };
    queue.forEach(function (cb) {
      cb();
    });

    function auto() {
      if (renderParam !== "explicit") document.querySelectorAll(".g-recaptcha").forEach(function (el) { render(el); });
      if (onload && typeof window[onload] === "function") window[onload]();
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", auto);
    else auto();
  }, 20);
})();
