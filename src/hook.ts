// The page hook. It runs in the page's own JavaScript world, before the page's
// scripts, and wraps the captcha vendors' APIs as they get defined:
//
//   grecaptcha.render / execute / getResponse / reset   (and grecaptcha.enterprise.*)
//   hcaptcha.render / execute / getResponse / reset
//   turnstile.render / execute / getResponse / reset
//
// From render() it learns the sitekey and keeps the site's callback; execute()
// returns our token. It knows nothing about the API key or the settings: it only
// talks to the content script, which decides.
//
// It has to wrap before it can know whether the extension is on: the page's scripts
// run next. When the content script then says nothing is solved here (the switch is
// off, or this site is skipped), the hook retires: every property it defined goes
// back to what the page put there, its listeners and timers go, and a wrapper the
// page already holds passes straight through to the vendor's function.
//
// A name does not prove a vendor: with hCaptcha loaded, `grecaptcha` is normally
// another name for `hcaptcha`. What a widget is follows from its sitekey.

import { classifyWidget, paramsFromDataset, paramsFromRender, sitekeyKind, type Kind, type WidgetParams } from "./shared/detect.ts";
import {
  INIT_EVENT,
  READY_EVENT,
  toContentEvent,
  toHookEvent,
  type ContentToHook,
  type HookToContent,
} from "./shared/messages.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Fn = (this: unknown, ...args: any[]) => any;

(() => {
  // Taken now, before a page script can replace them.
  const dispatch = EventTarget.prototype.dispatchEvent;
  const listen = EventTarget.prototype.addEventListener;
  const unlisten = EventTarget.prototype.removeEventListener;
  const Custom = CustomEvent;
  const { parse, stringify } = JSON;

  /** Set once nothing is solved in this frame: see retire(). */
  let retired = false;
  /** How to undo each property the hook defined. */
  const restores: Array<() => void> = [];
  const timers: Array<ReturnType<typeof setTimeout>> = [];

  // ---- the channel to the content script ---------------------------------

  let channel: string | null = null;
  const outbox: Array<[HookToContent, Element | null]> = [];

  function send(msg: HookToContent, el: Element | null = null): void {
    if (retired) return;
    if (!channel) {
      if (outbox.length < 200) outbox.push([msg, el]);
      return;
    }
    // Sent from the widget's container, so the content script gets the element as the event's target.
    const target: EventTarget = el && el.isConnected ? el : window;
    dispatch.call(target, new Custom(channel, { detail: stringify(msg), bubbles: true, composed: true }));
  }

  let fromContent: string | null = null;
  const onMessage = (ev: Event) => {
    try {
      onContent(parse(String((ev as CustomEvent).detail)) as ContentToHook);
    } catch (err) {
      console.error("[SafeConduct]", err);
    }
  };
  const onInit = (e: Event) => {
    if (channel || retired) return;
    const nonce = String((e as CustomEvent).detail);
    channel = toContentEvent(nonce);
    fromContent = toHookEvent(nonce);
    listen.call(window, fromContent, onMessage);
    send({ t: "linked" });
    for (const [msg, el] of outbox.splice(0)) send(msg, el);
  };
  listen.call(window, INIT_EVENT, onInit);
  dispatch.call(window, new Custom(READY_EVENT));

  // ---- what the hook remembers --------------------------------------------

  interface Rec {
    hid: number;
    /** The API object it was rendered through. */
    via: object;
    widgetId: unknown;
    el: Element | null;
    /** The site's callback: a function, or the name of a global one. */
    callback: unknown;
    p: WidgetParams;
    token?: string;
  }
  interface Answer {
    token: string;
    respKey?: string;
  }

  /** A vendor API object: the name it was first seen under, and every name it answers to. */
  interface Api {
    kind: Kind;
    enterprise: boolean;
    names: Set<Kind>;
  }

  const recs: Rec[] = [];
  const apis = new Map<object, Api>();
  const lastToken: Partial<Record<Kind, string>> = {};
  const waiting = new Map<number, { resolve: (a: Answer) => void; reject: () => void }>();
  let seq = 0;

  function onContent(msg: ContentToHook): void {
    if (msg.t === "apply") {
      const rec = recs.find((r) => r.hid === msg.hid);
      // The same widget may be on record twice, rendered through one API object that calls another.
      for (const r of recs) {
        if (rec && (r === rec || (r.el !== null && r.el === rec.el) || (r.p.kind === rec.p.kind && r.widgetId === rec.widgetId))) r.token = msg.token;
      }
      lastToken[msg.kind] = msg.token;
      for (const rid of msg.rids) {
        waiting.get(rid)?.resolve({ token: msg.token, respKey: msg.respKey });
        waiting.delete(rid);
      }
      if (!msg.quiet) callSite(rec?.callback ?? msg.callbackName, msg.token);
    } else if (msg.t === "refuse") {
      waiting.get(msg.rid)?.reject();
      waiting.delete(msg.rid);
    } else if (msg.t === "event") {
      dispatch.call(window, new Custom(`safeconduct:${msg.name}`, { detail: msg.detail }));
    } else if (msg.t === "retire") {
      retire();
    }
  }

  // ---- retiring --------------------------------------------------------------

  function retire(): void {
    if (retired) return;
    retired = true;
    for (const restore of restores.splice(0)) {
      try {
        restore();
      } catch {
        // The page froze the object meanwhile: it stays as it is.
      }
    }
    for (const timer of timers.splice(0)) clearTimeout(timer);
    unlisten.call(document, "DOMContentLoaded", trapAll);
    unlisten.call(window, "load", trapAll);
    unlisten.call(window, INIT_EVENT, onInit);
    if (fromContent) unlisten.call(window, fromContent, onMessage);
    // An execute() that waits for our answer gets the vendor's own.
    for (const call of waiting.values()) call.reject();
    waiting.clear();
    outbox.length = 0;
    recs.length = 0;
    apis.clear();
  }

  /** Calls the site's callback with the token: a function, or a global's name ("onSolved", "app.onSolved"). */
  function callSite(callback: unknown, token: string): void {
    let fn: unknown = callback;
    if (typeof callback === "string") {
      fn = callback.split(".").reduce<any>((o, part) => (o == null ? undefined : o[part]), window);
    }
    if (typeof fn !== "function") return;
    try {
      (fn as Fn)(token);
    } catch (err) {
      console.error("[SafeConduct] the site's captcha callback threw:", err);
    }
  }

  const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const dataOf = (el: Element | null): Record<string, string | undefined> => (el instanceof HTMLElement ? { ...el.dataset } : {});

  function elementOf(kind: Kind, container: unknown): Element | null {
    if (container instanceof Element) return container;
    if (typeof container !== "string" || !container) return null;
    const byId = document.getElementById(container.replace(/^#/, ""));
    if (byId || kind !== "turnstile") return byId;
    try {
      return document.querySelector(container);
    } catch {
      return null;
    }
  }

  const DECLARATIVE: Record<Kind, string> = {
    recaptcha: ".g-recaptcha[data-sitekey]",
    hcaptcha: ".h-captcha[data-sitekey]",
    turnstile: ".cf-turnstile[data-sitekey]",
  };

  // ---- the wrappers --------------------------------------------------------
  // `kind` is the name the API object was first seen under: it says how the object
  // takes its arguments. What a widget is, is in its record's parameters.

  function wrapRender(kind: Kind, enterprise: boolean, api: object, original: Fn): Fn {
    return function (this: unknown, ...args: any[]) {
      const widgetId = original.apply(this, args);
      if (retired) return widgetId;
      try {
        const el = elementOf(kind, args[0]);
        const options = args[1] && typeof args[1] === "object" ? (args[1] as Record<string, unknown>) : undefined;
        const found = paramsFromRender(kind, options, dataOf(el), enterprise);
        if (found) {
          // An impossible sitekey is reported as it is: the content script turns it into a failure.
          const p = classifyWidget(found) ?? found;
          const callback = typeof options?.["callback"] === "function" ? options["callback"] : p.callbackName;
          const rec: Rec = { hid: ++seq, via: api, widgetId, el, callback, p };
          recs.push(rec);
          send({ t: "render", hid: rec.hid, p }, el);
        }
      } catch (err) {
        console.error("[SafeConduct]", err);
      }
      return widgetId;
    };
  }

  /** The record an API call means: by widget id or container, or the first widget when none is named. */
  function findRec(kind: Kind, api: object, id: unknown): Rec | undefined {
    const mine = recs.filter((r) => r.via === api);
    if (id === undefined || id === null) return mine[0];
    const el = kind === "turnstile" ? elementOf(kind, id) : null;
    return mine.find((r) => r.widgetId === id || (el !== null && r.el === el));
  }

  /** What an execute() call asks for, or null when it is not ours to answer. */
  function planExecute(kind: Kind, enterprise: boolean, api: object, args: any[]): { p: WidgetParams; rec?: Rec; el: Element | null } | null {
    const options = args.find((a) => a && typeof a === "object" && !(a instanceof Element)) as Record<string, unknown> | undefined;
    const names = apis.get(api)?.names ?? new Set([kind]);
    const id = typeof args[0] === "string" || typeof args[0] === "number" || args[0] instanceof Element ? args[0] : undefined;
    const action = text(options?.["action"]);
    // execute() means "no click needed"; on reCAPTCHA, an action makes it a v3 widget rendered explicitly.
    const executed = (p: WidgetParams): WidgetParams =>
      p.kind === "recaptcha" && action ? { ...p, version: "v3", invisible: true, action } : { ...p, invisible: true };

    // A widget this API object rendered.
    const rec = findRec(kind, api, id);
    if (rec) return { p: executed(rec.p), rec, el: rec.el };

    // reCAPTCHA v3: execute("sitekey", { action }). Where hCaptcha answers to this name
    // too, a string that is no reCAPTCHA key is one of its widget ids instead.
    if (kind === "recaptcha" && typeof id === "string" && (sitekeyKind(id) === "recaptcha" || !names.has("hcaptcha"))) {
      return { p: { kind, sitekey: id, version: "v3", enterprise, invisible: true, ...(action ? { action } : {}) }, el: null };
    }

    // A widget the vendor rendered by itself from the page's markup.
    if (kind === "turnstile") {
      const el = elementOf(kind, id) ?? document.querySelector(DECLARATIVE.turnstile);
      const found = paramsFromRender(kind, options, dataOf(el), false);
      return found ? { p: executed(classifyWidget(found) ?? found), el } : null;
    }
    for (const el of document.querySelectorAll(`${DECLARATIVE.recaptcha}, ${DECLARATIVE.hcaptcha}`)) {
      const found = paramsFromDataset(el.classList.contains("h-captcha") ? "hcaptcha" : "recaptcha", dataOf(el), el.tagName, enterprise);
      const p = found && classifyWidget(found);
      if (p && names.has(p.kind)) return { p: executed(p), el };
    }
    return null;
  }

  function wrapExecute(kind: Kind, enterprise: boolean, api: object, original: Fn): Fn {
    return function (this: unknown, ...args: any[]) {
      const vendor = () => original.apply(this, args);
      if (retired) return vendor();
      let plan: ReturnType<typeof planExecute> = null;
      try {
        plan = planExecute(kind, enterprise, api, args);
      } catch (err) {
        console.error("[SafeConduct]", err);
      }
      if (!plan) return vendor();

      const { p, rec, el } = plan;
      const answer = new Promise<Answer>((resolve, reject) => {
        const rid = ++seq;
        waiting.set(rid, { resolve, reject });
        send({ t: "execute", rid, hid: rec?.hid, p }, el);
      });
      // No token (nothing is solved on this site, or the solve failed): the vendor's own execute() runs.
      // The answer has the shape of the vendor the widget really is.
      if (p.kind === "recaptcha") return answer.then((a) => a.token, vendor);
      if (p.kind === "hcaptcha") {
        const result = answer.then((a) => ({ response: a.token, key: a.respKey ?? "" }), vendor);
        if (args.some((a) => a && typeof a === "object" && a.async === true)) return result;
        result.catch(() => {});
        return undefined;
      }
      answer.then(() => {}, vendor).catch(() => {});
      return undefined;
    };
  }

  /** The last token given to a widget of any vendor this API object answers for. */
  function tokenFor(kind: Kind, api: object): string | undefined {
    for (const name of apis.get(api)?.names ?? [kind]) if (lastToken[name]) return lastToken[name];
    return undefined;
  }

  function wrapGetResponse(kind: Kind, _enterprise: boolean, api: object, original: Fn): Fn {
    return function (this: unknown, ...args: any[]) {
      if (retired) return original.apply(this, args);
      const ours = findRec(kind, api, args[0])?.token;
      if (ours) return ours;
      let own: unknown;
      try {
        own = original.apply(this, args);
      } catch (err) {
        if (!tokenFor(kind, api)) throw err;
      }
      return own || tokenFor(kind, api) || own;
    };
  }

  function wrapReset(kind: Kind, _enterprise: boolean, api: object, original: Fn): Fn {
    return function (this: unknown, ...args: any[]) {
      const result = original.apply(this, args);
      if (retired) return result;
      try {
        const rec = findRec(kind, api, args[0]);
        if (rec) rec.token = undefined;
        const kinds = [...(apis.get(api)?.names ?? [kind])];
        for (const name of kinds) delete lastToken[name];
        send({ t: "reset", hid: rec?.hid, kinds }, rec?.el ?? null);
      } catch (err) {
        console.error("[SafeConduct]", err);
      }
      return result;
    };
  }

  // ---- catching the vendors' APIs as they appear ---------------------------

  /** Passes every value the property gets, now or later, through `wrap`; retire() puts the plain property back. */
  function trap(obj: any, name: string, wrap: (value: any) => any): void {
    if (retired) return;
    try {
      const current = Object.getOwnPropertyDescriptor(obj, name);
      if (current && (!current.configurable || current.get || current.set)) return;
      // What the page put there, and what it gets back when it reads.
      let raw: any = current?.value;
      let value: any = current ? wrap(raw) : undefined;
      let assigned = false;
      const get = () => value;
      Object.defineProperty(obj, name, {
        configurable: true,
        enumerable: true,
        get,
        set: (next) => {
          assigned = true;
          raw = next;
          try {
            value = wrap(next);
          } catch {
            value = next;
          }
        },
      });
      restores.push(() => {
        // Replaced by the page since: not ours to touch.
        if (Object.getOwnPropertyDescriptor(obj, name)?.get !== get) return;
        if (!current && !assigned) delete obj[name];
        else Object.defineProperty(obj, name, { configurable: true, enumerable: current?.enumerable ?? true, writable: current?.writable ?? true, value: raw });
      });
    } catch {
      // A frozen object: nothing to wrap.
    }
  }

  const wrapped = new WeakSet<object>();

  function instrument(name: Kind, api: any, enterprise: boolean): void {
    // Again for a known object: it may answer to one more name now (hCaptcha as
    // `grecaptcha`), and a method defined over our trap is trapped anew.
    const known: Api = apis.get(api) ?? { kind: name, enterprise, names: new Set() };
    known.names.add(name);
    apis.set(api, known);
    const method = (make: (kind: Kind, enterprise: boolean, api: object, original: Fn) => Fn) => (fn: any) => {
      if (typeof fn !== "function" || wrapped.has(fn)) return fn;
      const out = make(known.kind, known.enterprise, api, fn);
      wrapped.add(out);
      return out;
    };
    trap(api, "render", method(wrapRender));
    trap(api, "execute", method(wrapExecute));
    trap(api, "getResponse", method(wrapGetResponse));
    trap(api, "reset", method(wrapReset));
    if (known.kind === "recaptcha" && !known.enterprise) trap(api, "enterprise", (v) => watch("recaptcha", v, true));
  }

  function watch(kind: Kind, api: any, enterprise = false): any {
    if (api && (typeof api === "object" || typeof api === "function")) instrument(kind, api, enterprise);
    return api;
  }

  function trapAll(): void {
    trap(window, "grecaptcha", (v) => watch("recaptcha", v));
    trap(window, "hcaptcha", (v) => watch("hcaptcha", v));
    trap(window, "turnstile", (v) => watch("turnstile", v));
    for (const [api, { kind, enterprise }] of apis) instrument(kind, api, enterprise);
  }
  trapAll();

  // Cloudflare's "Just a moment..." page is the site's own check, not a captcha of its
  // page. Turnstile's loader there stops when the name `turnstile` is already on window,
  // and the check then reloads the page, again and again. The page sets `_cf_chl_opt`
  // in an inline script before it loads anything, so that assignment is the sign: the
  // option becomes a plain property and the hook steps aside before the loader looks.
  (function watchForCloudflareCheck(): void {
    const name = "_cf_chl_opt";
    if (Object.getOwnPropertyDescriptor(window, name)) return;
    const plain = (value: unknown) => Object.defineProperty(window, name, { configurable: true, enumerable: true, writable: true, value });
    try {
      Object.defineProperty(window, name, {
        configurable: true,
        enumerable: true,
        get: () => undefined,
        set: (value) => {
          plain(value);
          send({ t: "wall" });
          retire();
        },
      });
      restores.push(() => {
        if (Object.getOwnPropertyDescriptor(window, name)?.set) delete (window as any)[name];
      });
    } catch {
      // A window that refuses the property: nothing to watch.
    }
  })();

  // A script that uses Object.defineProperty instead of assigning replaces a trap
  // without setting it off. Look again a few times while the page loads.
  listen.call(document, "DOMContentLoaded", trapAll);
  listen.call(window, "load", trapAll);
  for (const ms of [100, 250, 500, 1000, 2000, 5000, 10000]) timers.push(setTimeout(trapAll, ms));
})();
