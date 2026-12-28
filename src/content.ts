// The content script. It runs in every frame, in the extension's isolated world:
// the page cannot read its variables. It finds the captcha widgets (from the page
// hook's reports and from the page's markup), asks the background worker for a
// token, puts the token into the page and sets the signal an automation script
// waits for. It never sees the API key.
//
// While the extension is switched off it does none of that: it asks the background
// worker once, tells the page hook to put the page back as it was, and stops.
//
// While a captcha is solved it shows a note in the page's corner (src/note.ts),
// in the top page only, unless config.json says `"notice": false`.
//
// One thing it does switched on or off, and only when the popup asks: it reads which
// captchas the page has, for the popup's sitekey finder (see findHere). That changes
// nothing on the page and solves nothing.

import type { CaptchaType, PageSettings } from "./shared/config.ts";
import { hideNote, showNote } from "./note.ts";
import type { Names } from "./shared/providers.ts";
import { noteWords } from "./shared/view.ts";
import {
  classifyWidget,
  INVALID_SITEKEY,
  isEnterpriseScript,
  paramsFromDataset,
  parseCaptchaFrameUrl,
  sitekeyKind,
  taskType,
  widgetKey,
  type Kind,
  type WidgetParams,
} from "./shared/detect.ts";
import {
  FIND_PORT,
  isChallengePage,
  keysInText,
  mergeEvidence,
  paramsFromScriptUrl,
  paramsFromUrl,
  type Evidence,
  type FoundCaptcha,
} from "./shared/find.ts";
import {
  INIT_EVENT,
  READY_EVENT,
  SOLVE_PORT,
  toContentEvent,
  toHookEvent,
  type ContentToHook,
  type HelloReply,
  type HookToContent,
  type OffMessage,
  type SettingsMessage,
  type SignalMessage,
  type SkippedMessage,
  type SignalState,
  type SolveDetail,
  type SolveReply,
  type TaskMade,
  type SolveRequest,
} from "./shared/messages.ts";

const isTop = window === window.top;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---- the channel to the page hook -------------------------------------------

const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
let linked = false;
/** Set once nothing is solved in this frame (any more): see stop(). */
let stopped = false;
let observer: MutationObserver | undefined;

function toHook(msg: ContentToHook): void {
  window.dispatchEvent(new CustomEvent(toHookEvent(nonce), { detail: JSON.stringify(msg) }));
}

function fromHook(e: Event): void {
  let msg: HookToContent;
  try {
    msg = JSON.parse(String((e as CustomEvent).detail)) as HookToContent;
  } catch {
    return;
  }
  if (msg.t === "linked") {
    linked = true;
    return;
  }
  // Cloudflare's own check in front of the site: nothing is solved on this page.
  if (msg.t === "wall") {
    stop(false);
    return;
  }
  const el = e.target instanceof Element ? e.target : null;
  void onHook(msg, el);
}
window.addEventListener(toContentEvent(nonce), fromHook);

// Hand the hook the event names. Both scripts start before the page's own scripts,
// in either order: the hook answers at once when it is already there, otherwise it
// says so when it starts.
const sendInit = () => window.dispatchEvent(new CustomEvent(INIT_EVENT, { detail: nonce }));
sendInit();
if (!linked) window.addEventListener(READY_EVENT, sendInit, { once: true });

// ---- the settings ------------------------------------------------------------

const OFF: HelloReply = { active: false, off: true, settings: { types: [], delayMs: 0, notice: false } };
/** The settings in force: from the background worker's first answer, then from every change made in Settings. */
let live: PageSettings = OFF.settings;
/** The solvers' names, for the note. */
let names: Names = {};
const hello: Promise<HelloReply> = chrome.runtime
  .sendMessage({ t: "hello", frameUrl: pageUrl() })
  .then((reply: HelloReply | undefined) => reply ?? OFF)
  .catch(() => OFF)
  .then((reply) => {
    live = reply.settings;
    names = reply.names ?? {};
    return reply;
  });

/** The address of this frame's page; for a frame without one (srcdoc, about:blank), its parent's. */
function pageUrl(): string {
  if (/^https?:/.test(location.href)) return location.href;
  try {
    return window.parent.location.href;
  } catch {
    return location.href;
  }
}

const enabledFor = (settings: PageSettings, p: WidgetParams) => settings.types.includes(taskType(p));

// ---- the widgets --------------------------------------------------------------

interface Widget {
  p: WidgetParams;
  el: Element | null;
  /** The hook's number for it, when the site rendered it through the vendor's API. */
  hid?: number;
  state: SignalState;
  /** The token it was last solved with. */
  token?: string;
  respKey?: string;
  solves: number;
  /** execute() calls waiting for this widget's token. */
  rids: number[];
  /** Let the next click on a bound button through to the vendor. */
  pass?: boolean;
}

const MAX_SOLVES_PER_WIDGET = 3;
const widgets: Widget[] = [];
const byElement = new WeakMap<Element, Widget>();

/** The widget for these parameters and this element: the one already known, or a new one. */
function adopt(p: WidgetParams, el: Element | null, hid?: number): { widget: Widget; isNew: boolean } {
  const same = (w: Widget) => widgetKey(w.p) === widgetKey(p);
  let widget = el ? byElement.get(el) : undefined;
  // Found by its frame first, and now rendered into a container around that frame.
  if (!widget && el) widget = widgets.find((w) => w.el !== null && el.contains(w.el) && same(w));
  // Seen without its element before, or now: the same widget if the parameters agree.
  if (!widget && (!el || hid === undefined)) widget = widgets.find((w) => same(w) && (!w.el || !el));
  if (widget) {
    if (hid !== undefined && widget.hid === undefined) {
      widget.hid = hid;
      // What render() was given is more exact than the markup, but keep a callback name the markup had.
      widget.p = { ...p, callbackName: p.callbackName ?? widget.p.callbackName };
    }
    if (el && widget.el !== el) {
      widget.el ??= el;
      byElement.set(el, widget);
    }
    return { widget, isNew: false };
  }
  widget = { p, el, hid, state: "detected", solves: 0, rids: [] };
  widgets.push(widget);
  if (el) byElement.set(el, widget);
  return { widget, isNew: true };
}

/** Elements whose sitekey was refused: reported once, however often they are found again. */
const refused = new WeakSet<Element>();
/** Found with a type that is switched off: told once per element (per type for one without). */
const skippedEls = new WeakSet<Element>();
const skippedTypes = new Set<CaptchaType>();

/**
 * Widgets the site rendered through the vendor's API while their type was switched
 * off: kept, so switching the type on in Settings solves them without a reload (the
 * markup alone may not show them: Turnstile keeps its frame in a closed shadow root).
 */
const skippedRenders: Array<{ msg: Extract<HookToContent, { t: "render" }>; el: Element | null }> = [];
const MAX_SKIPPED_RENDERS = 20;

/** A captcha whose type is switched off: the popup says "Found, not solved". Nothing reaches the page. */
function reportSkipped(p: WidgetParams, el: Element | null): void {
  const type = taskType(p);
  if (el ? skippedEls.has(el) : skippedTypes.has(type)) return;
  if (el) skippedEls.add(el);
  else skippedTypes.add(type);
  chrome.runtime.sendMessage({ t: "skipped", type } satisfies SkippedMessage).catch(() => {});
}

/**
 * The widget as its sitekey says it is (the markup may be another vendor's), or
 * null when it is not to be solved: its type is switched off, or its sitekey cannot
 * be one. The second case is reported as a failure and nothing is sent to the API.
 */
function accept(found: WidgetParams, el: Element | null, settings: PageSettings): WidgetParams | null {
  const p = classifyWidget(found);
  if (p) {
    if (enabledFor(settings, p)) return p;
    reportSkipped(p, el);
    return null;
  }
  if (enabledFor(settings, found) && !(el && refused.has(el))) {
    signal("failed", { ...detected(found), error: { ...INVALID_SITEKEY } });
  }
  if (el) refused.add(el);
  return null;
}

async function onHook(msg: HookToContent, el: Element | null): Promise<void> {
  if (msg.t === "render" || msg.t === "execute") noteSeen(msg.p, msg.t === "execute");
  const reply = await hello;
  const settings = live;
  const active = reply.active && !stopped;

  if (msg.t === "execute") {
    const p = active ? accept(msg.p, null, settings) : null;
    if (!p) {
      toHook({ t: "refuse", rid: msg.rid });
      return;
    }
    // A known widget, or a one-off (every reCAPTCHA v3 execute() wants a new token).
    const known = widgets.find((w) => msg.hid !== undefined && w.hid === msg.hid) ?? (el ? byElement.get(el) : undefined);
    const widget: Widget = known ?? { p, el, state: "detected", solves: 0, rids: [] };
    widget.rids.push(msg.rid);
    if (widget.state !== "solving") {
      if (!known) signal("detected", detected(p));
      void solveWidget(widget, p);
    }
    return;
  }

  if (!active) return;

  if (msg.t === "render") {
    const p = accept(msg.p, el, settings);
    if (!p) {
      const known = classifyWidget(msg.p);
      if (known && !enabledFor(settings, known) && skippedRenders.length < MAX_SKIPPED_RENDERS) skippedRenders.push({ msg, el });
      return;
    }
    const { widget, isNew } = adopt(p, el, msg.hid);
    if (isNew) void start(widget, settings);
    // Solved from the markup before the site rendered it: the hook's record still needs the token.
    else if (widget.state === "solved" && widget.token) {
      toHook({ t: "apply", hid: widget.hid, rids: [], kind: widget.p.kind, token: widget.token, quiet: true });
    }
    return;
  }

  if (msg.t === "reset") {
    // The site threw the token away (a refused login, say): solve again, a few times at most.
    const widget = widgets.find((w) => (msg.hid !== undefined ? w.hid === msg.hid : msg.kinds.includes(w.p.kind) && w.hid === undefined));
    if (!widget || widget.state !== "solved") return;
    widget.token = undefined;
    widget.state = "detected";
    if (!widget.p.invisible && widget.solves < MAX_SOLVES_PER_WIDGET) void start(widget, settings);
  }
}

async function start(widget: Widget, settings: PageSettings): Promise<void> {
  signal("detected", detected(widget.p));
  // An invisible widget is solved when the site asks: on execute(), or a click on its button.
  if (widget.p.invisible) return;
  if (settings.delayMs > 0) await sleep(settings.delayMs);
  await solveWidget(widget, widget.p);
}

async function solveWidget(widget: Widget, p: WidgetParams): Promise<boolean> {
  widget.state = "solving";
  widget.solves++;
  signal("solving", detected(p));
  const reply = await requestSolve(p);
  if (!reply.ok) {
    widget.state = "failed";
    for (const rid of widget.rids.splice(0)) toHook({ t: "refuse", rid });
    signal("failed", reply.detail);
    return false;
  }
  await rendered(widget);
  fill(widget, p, reply.token);
  widget.state = "solved";
  widget.token = reply.token;
  // The signal first: the site's callback may submit the form and take the page away.
  signal("solved", reply.detail);
  toHook({
    t: "apply",
    hid: widget.hid,
    rids: widget.rids.splice(0),
    kind: p.kind,
    token: reply.token,
    respKey: reply.respKey,
    callbackName: p.callbackName,
  });
  return true;
}

function detected(p: WidgetParams): SolveDetail {
  return { type: taskType(p), taskId: null, provider: null, cost: null, ms: null, error: null };
}

function requestSolve(p: WidgetParams): Promise<SolveReply> {
  return new Promise((resolve) => {
    const started = Date.now();
    let answered = false;
    // The task's id, told as soon as the task exists: a solve the worker loses still links to it.
    let taskId: string | null = null;
    const lost = (message: string): SolveReply => ({
      ok: false,
      detail: { ...detected(p), taskId, ms: Date.now() - started, error: { code: "EXTENSION_ERROR", message } },
    });
    try {
      const port = chrome.runtime.connect({ name: SOLVE_PORT });
      port.onMessage.addListener((reply: SolveReply | TaskMade) => {
        if ("t" in reply) {
          if (reply.t === "task" && typeof reply.taskId === "string") taskId = reply.taskId;
          return;
        }
        answered = true;
        resolve(reply);
        port.disconnect();
      });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // seen: the reason is in the reply below
        if (!answered) resolve(lost("the extension's background worker stopped before it answered"));
      });
      const request: SolveRequest = { params: p, pageUrl: pageUrl(), userAgent: navigator.userAgent };
      port.postMessage(request);
    } catch (err) {
      resolve(lost(err instanceof Error ? err.message : String(err)));
    }
  });
}

/** Waits a little for the vendor's script to fill the container, so its render does not wipe our field. */
async function rendered(widget: Widget): Promise<void> {
  const el = widget.el;
  if (!el || widget.hid !== undefined || el.tagName === "BUTTON") return;
  for (let waited = 0; waited < 5000 && el.isConnected && el.childElementCount === 0; waited += 100) await sleep(100);
}

// ---- putting the token into the page -------------------------------------------

/** Fills the response fields the vendors' widgets keep in the page; makes the field when a visible widget has none. */
function fill(widget: Widget, p: WidgetParams, token: string): void {
  const names =
    p.kind === "recaptcha"
      ? ["g-recaptcha-response"]
      : p.kind === "hcaptcha"
        ? ["h-captcha-response", "g-recaptcha-response"]
        : [p.fieldName ?? "cf-turnstile-response"];
  const el = widget.el;
  const scopes: ParentNode[] = el ? [el, ...(el.closest("form") ? [el.closest("form")!] : [])] : [document];
  let filled = 0;
  for (const name of names) {
    const selector = `textarea[name="${CSS.escape(name)}"], input[name="${CSS.escape(name)}"]`;
    for (const scope of scopes) {
      const fields = scope.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(selector);
      fields.forEach((field) => (field.value = token));
      filled += fields.length;
      if (fields.length) break;
    }
  }
  if (filled || !el || p.invisible || p.version === "v3" || el.tagName === "BUTTON") return;
  const name = names[0]!;
  const field = document.createElement(p.kind === "turnstile" ? "input" : "textarea");
  if (field instanceof HTMLInputElement) field.type = "hidden";
  else field.style.display = "none";
  field.name = name;
  field.value = token;
  el.appendChild(field);
}

// ---- finding widgets in the markup -----------------------------------------------

const DECLARATIVE: Array<[Kind, string]> = [
  ["recaptcha", ".g-recaptcha[data-sitekey]"],
  ["hcaptcha", ".h-captcha[data-sitekey]"],
  ["turnstile", ".cf-turnstile[data-sitekey]"],
];

/** Is the node inside an element already dealt with: a known widget, or one whose sitekey was refused? */
function insideKnownWidget(node: Element): boolean {
  for (let n: Element | null = node; n; n = n.parentElement) if (byElement.has(n) || refused.has(n)) return true;
  return false;
}

function scan(settings: PageSettings): void {
  const enterprise = Array.from(document.scripts).some((s) => isEnterpriseScript(s.src));
  const found = (raw: WidgetParams | null, el: Element) => {
    const p = raw && accept(raw, el, settings);
    if (!p) return;
    const { widget, isNew } = adopt(p, el);
    if (isNew) void start(widget, settings);
  };

  // The class says whose markup it is, not whose widget: accept() goes by the sitekey.
  for (const [kind, selector] of DECLARATIVE) {
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      if (byElement.has(el) || refused.has(el)) continue;
      found(paramsFromDataset(kind, { ...el.dataset }, el.tagName, kind === "recaptcha" && enterprise), el);
    }
  }
  // Then the widgets with no markup of their own, known only by the vendor's frame.
  for (const frame of document.querySelectorAll<HTMLIFrameElement>("iframe[src]")) {
    const p = parseCaptchaFrameUrl(frame.src);
    const el = frame.parentElement;
    // An invisible widget's frame is only its badge; execute() tells us about that one.
    if (p && !p.invisible && el && !insideKnownWidget(frame)) found(p, el);
  }
}

/** A click on a button the vendor bound a check to: answer it with our token, through the site's callback. */
function onClick(e: MouseEvent): void {
  const button = e.target instanceof Element ? e.target.closest("button[data-sitekey]") : null;
  const widget = button ? byElement.get(button) : undefined;
  if (!button || !widget || !widget.p.invisible || widget.hid !== undefined) return;
  if (widget.pass) {
    widget.pass = false;
    return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  if (widget.state === "solving") return;
  void solveWidget(widget, widget.p).then((ok) => {
    if (ok) return;
    // No token: hand the click to the vendor after all.
    widget.pass = true;
    (button as HTMLElement).click();
  });
}

// ---- the sitekey finder ---------------------------------------------------------------
// The popup lists the captchas of the page it is about, for a person who wants their
// parameters. It connects to the tab, and every frame's content script answers once
// with what it finds. This is the one thing that stays when the extension is switched
// off: a listener in the extension's own world, which the page cannot see, and a read
// of the page when the popup asks. Nothing is written, solved or sent anywhere else.

/**
 * What the page hook saw the site do, the most exact there is: render() options, an
 * execute() with its action. Only while captchas are solved in this frame: switched
 * off (or on a skipped site) the hook is gone and the finder goes by the page alone,
 * the same whether or not a call slipped through before the switch was known.
 */
const seen = new Map<string, Evidence>();
const MAX_SEEN = 50;
/** How much of a page's code is read for sitekeys: its first eight million characters. */
const MAX_CODE = 8_000_000;

function noteSeen(p: WidgetParams, ran: boolean): void {
  // Once nothing is solved here, the hook's reports are over; see stop().
  if (stopped) return;
  const key = [p.kind, p.sitekey, p.version ?? "", p.action ?? ""].join("|");
  if (!seen.has(key) && seen.size >= MAX_SEEN) return;
  seen.set(key, { p, ran: ran || seen.get(key)?.ran === true });
}

/**
 * The frames of Turnstile widgets. Turnstile keeps its frame in a closed shadow root
 * beside its response field; an extension's content script may look inside one.
 */
function turnstileFrames(): HTMLIFrameElement[] {
  const rootOf = (el: Element): ShadowRoot | null => {
    try {
      return chrome.dom?.openOrClosedShadowRoot(el as HTMLElement) ?? el.shadowRoot;
    } catch {
      return el.shadowRoot;
    }
  };
  const frames: HTMLIFrameElement[] = [];
  for (const field of document.querySelectorAll('input[name="cf-turnstile-response"], input[id^="cf-chl-widget-"]')) {
    const box = field.parentElement;
    if (!box) continue;
    for (const el of [box, ...box.querySelectorAll("*")]) {
      const root = rootOf(el);
      if (root) frames.push(...root.querySelectorAll<HTMLIFrameElement>("iframe[src]"));
    }
  }
  return frames;
}

/** The captchas of this frame's page, from everything that points at one. Reads only. */
function findHere(): FoundCaptcha[] {
  // What the site was seen doing comes first: it is the most exact.
  const evidence: Evidence[] = [...seen.values()];
  const add = (p: WidgetParams | null) => {
    if (p) evidence.push({ p });
  };
  // What the page loaded, by address: a widget's frame and the v3 loader are in this
  // list also when the frame is out of reach or the script tag was removed.
  let loaded: string[] = [];
  try {
    loaded = performance.getEntriesByType("resource").map((entry) => entry.name);
  } catch {
    // No list, then.
  }
  const scripts = Array.from(document.scripts, (s) => s.src).filter(Boolean);
  const enterprise = [...scripts, ...loaded].some(isEnterpriseScript);

  // Markup: any element with a sitekey. The sitekey says whose widget it is.
  for (const el of document.querySelectorAll<HTMLElement>("[data-sitekey]")) {
    const kind = sitekeyKind(el.dataset["sitekey"] ?? "");
    if (kind) add(paramsFromDataset(kind, { ...el.dataset }, el.tagName, kind === "recaptcha" && enterprise));
  }
  // The vendors' frames, an invisible widget's badge too.
  for (const frame of [...document.querySelectorAll<HTMLIFrameElement>("iframe[src]"), ...turnstileFrames()]) add(parseCaptchaFrameUrl(frame.src));
  for (const src of scripts) add(paramsFromScriptUrl(src));
  for (const url of loaded) add(paramsFromUrl(url));
  // Last, the sitekeys that only stand in the page's code: a page that shows its
  // captcha when it is needed often carries the sitekey from the start.
  try {
    evidence.push(...keysInText(document.documentElement.outerHTML.slice(0, MAX_CODE)));
  } catch {
    // A document without an element, then.
  }
  const found = mergeEvidence(evidence, pageUrl());
  // Cloudflare's own check in front of the site has a Turnstile too: say whose it is.
  if (isChallengePage([...scripts, ...loaded])) for (const c of found) if (c.p.kind === "turnstile" && !c.fromCode) c.wall = true;
  return found;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== FIND_PORT) return;
  try {
    port.postMessage(findHere());
  } catch {
    // The popup closed meanwhile.
  }
});

// ---- the signal for the automation script ------------------------------------------

function signal(state: SignalState, detail: SolveDetail): void {
  if (isTop) applySignal(state, detail);
  // The background worker keeps it for the popup and the toolbar button, and passes a
  // frame's on to the top page: a captcha in a frame still shows there.
  chrome.runtime.sendMessage({ t: "signal", state, detail } satisfies SignalMessage).catch(() => {});
}

function applySignal(state: SignalState, detail: SolveDetail): void {
  const html = document.documentElement;
  html.setAttribute("data-safeconduct", state);
  html.setAttribute("data-safeconduct-detail", JSON.stringify(detail));
  if (state !== "solving") toHook({ t: "event", name: state, detail });
  notify(state, detail);
}

/** The note in the page's corner, for the top page's latest captcha (src/note.ts). */
function notify(state: SignalState, detail: SolveDetail): void {
  if (!isTop || !live.notice || wentOff) return;
  const words = noteWords(state, detail, names);
  if (!words) return;
  try {
    showNote(words);
  } catch (err) {
    console.warn("[SafeConduct] the note could not be shown:", err instanceof Error ? err.message : err);
  }
}

function fromBackground(msg: SignalMessage | OffMessage | SettingsMessage): void {
  if (msg?.t === "signal" && isTop) applySignal(msg.state, msg.detail);
  else if (msg?.t === "off") stop(true);
  else if (msg?.t === "settings" && msg.settings && !stopped) {
    // Settings changed: what is found from now on is solved by them; a captcha of a type
    // just switched on is looked for again.
    live = msg.settings;
    if (!observer) return;
    for (const r of skippedRenders.splice(0)) void onHook(r.msg, r.el);
    scan(live);
  }
}
chrome.runtime.onMessage.addListener(fromBackground);

// ---- start, and stop ----------------------------------------------------------------


/**
 * Nothing is solved in this frame (any more): the page hook puts the vendors' APIs
 * back and this script stops looking. With `off`, the switch is off and nothing of
 * the extension is to stay on the page: the listeners go too. What a solve already
 * did (a filled field, the signal) is left as it is. The sitekey finder's listener
 * stays: it is not on the page, and it waits for the popup.
 */
/** The switch went off: nothing of the extension stays on the page, the note neither. */
let wentOff = false;

function stop(off: boolean): void {
  stopped = true;
  if (off) {
    wentOff = true;
    hideNote();
  }
  seen.clear();
  if (linked) toHook({ t: "retire" });
  // The hook has not started yet: it is told as soon as it has (after sendInit, which was added first).
  else window.addEventListener(READY_EVENT, () => toHook({ t: "retire" }), { once: true });
  observer?.disconnect();
  observer = undefined;
  window.removeEventListener("click", onClick, true);
  if (!off) return;
  window.removeEventListener(toContentEvent(nonce), fromHook);
  chrome.runtime.onMessage.removeListener(fromBackground);
}

void hello.then(({ active, off }) => {
  if (!active) {
    stop(off);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const scanSoon = () => {
    if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        if (!stopped) scan(live);
      }, 50);
    }
  };
  observer = new MutationObserver(scanSoon);
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["src", "data-sitekey", "class"],
  });
  window.addEventListener("click", onClick, true);
  // Not at once: what the hook reported while the settings were on their way is handled first.
  scanSoon();
});
