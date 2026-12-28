// The note in the page's corner: "Solving captcha…", "Captcha solved", "Captcha not
// solved" and why. Only in the top page, and only while config.json's `notice` is not
// false. It sits in a closed shadow root, so the site's styles cannot change it and
// its scripts cannot read it; its styles are a constructed style sheet, which a
// page's Content Security Policy does not block. A solved note goes after four
// seconds; a failed one stays until it is closed; a solving one becomes the next.
//
// A site can see that an element was added to the page (the shadow root's host, at
// the end of <html>). It only appears once a captcha is being solved, and a script
// that wants the page untouched sets `"notice": false`.

import type { NoteWords } from "./shared/view.ts";

const SOLVED_MS = 4000;

const STYLE = `
:host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; display: block; }
.n {
  display: flex; align-items: stretch; min-width: 240px; max-width: 340px; border-radius: 10px; overflow: hidden;
  background: #131814; color: #f1f1ec; border: 1px solid #2b302c; box-shadow: 0 8px 28px rgba(0, 0, 0, 0.28);
  font: 500 13.5px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; position: relative;
  transition: opacity 0.25s, transform 0.25s;
}
.n.hide { opacity: 0; transform: translateY(8px); pointer-events: none; }
.side { display: grid; place-items: center; width: 40px; flex: none; background: #c8ff00; color: #0c100d; }
.bad .side { background: #ff2d55; color: #fff; }
.warn .side { background: #2b302c; color: #f5b942; }
.side svg { width: 20px; height: 20px; }
.txt { padding: 9px 12px; display: grid; gap: 2px; flex: 1; min-width: 0; }
.txt b { font-weight: 700; font-size: 14px; }
.txt small { color: #b5bab5; font-size: 12px; font-weight: 400; }
.x { background: none; border: 0; color: #989d98; padding: 0 12px; cursor: pointer; font: 18px/1 system-ui, sans-serif; }
.x:hover { color: #f1f1ec; }
.bar { position: absolute; left: 40px; right: 0; bottom: 0; height: 2px; background: #c8ff00; transform-origin: left; animation: shrink ${SOLVED_MS}ms linear forwards; }
@keyframes shrink { to { transform: scaleX(0); } }
.spin { width: 16px; height: 16px; border: 2px solid rgba(245, 185, 66, 0.3); border-top-color: #f5b942; border-radius: 50%; animation: rot 0.8s linear infinite; }
@keyframes rot { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .n, .bar, .spin { transition: none; animation: none; } }
`;

const SVG = "http://www.w3.org/2000/svg";
function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", path);
  p.setAttribute("fill", "none");
  p.setAttribute("stroke", "currentColor");
  p.setAttribute("stroke-width", "3");
  p.setAttribute("stroke-linecap", "round");
  p.setAttribute("stroke-linejoin", "round");
  svg.append(p);
  return svg;
}
const CHECK = "M5 12.5l4.5 4.5L19 7.5";
const CROSS = "M6 6l12 12M18 6L6 18";

let host: HTMLElement | null = null;
let root: ShadowRoot | null = null;
let hideTimer: ReturnType<typeof setTimeout> | undefined;

function ensureRoot(): ShadowRoot {
  if (host?.isConnected && root) return root;
  host = document.createElement("safeconduct-note");
  root = host.attachShadow({ mode: "closed" });
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    root.adoptedStyleSheets = [sheet];
  } catch {
    // A browser without constructed style sheets in this world: a style element in the shadow root.
    const style = document.createElement("style");
    style.textContent = STYLE;
    root.append(style);
  }
  (document.documentElement ?? document).appendChild(host);
  return root;
}

/** Shows the note, in place of the one before. */
export function showNote(words: NoteWords): void {
  const shadow = ensureRoot();
  clearTimeout(hideTimer);
  const box = document.createElement("div");
  box.className = `n ${words.tone}`;
  box.setAttribute("role", words.tone === "bad" ? "alert" : "status");
  box.setAttribute("aria-live", words.tone === "bad" ? "assertive" : "polite");
  const side = document.createElement("div");
  side.className = "side";
  if (words.tone === "warn" && words.title.startsWith("Solving")) {
    const spin = document.createElement("span");
    spin.className = "spin";
    side.append(spin);
  } else side.append(icon(words.tone === "good" ? CHECK : words.tone === "bad" ? CROSS : CHECK));
  const txt = document.createElement("div");
  txt.className = "txt";
  const b = document.createElement("b");
  b.textContent = words.title;
  const small = document.createElement("small");
  small.textContent = words.sub;
  txt.append(b, small);
  const close = document.createElement("button");
  close.type = "button";
  close.className = "x";
  close.setAttribute("aria-label", "Close");
  close.textContent = "×";
  close.addEventListener("click", () => hideNote());
  box.append(side, txt, close);
  if (words.tone === "good") {
    const bar = document.createElement("span");
    bar.className = "bar";
    box.append(bar);
    hideTimer = setTimeout(hideNote, SOLVED_MS);
  }
  shadow.replaceChildren(...Array.from(shadow.querySelectorAll("style")), box);
}

/** Takes the note away, and its host with it. */
export function hideNote(): void {
  clearTimeout(hideTimer);
  const box = root?.querySelector(".n");
  if (!box) return;
  box.classList.add("hide");
  const gone = host;
  setTimeout(() => {
    if (gone === host && root?.querySelector(".n.hide")) {
      host?.remove();
      host = root = null;
    }
  }, 300);
}
