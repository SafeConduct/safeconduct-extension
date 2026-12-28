// The Chrome Web Store listing's pictures: store icon, screenshots, promo tiles.
//   docker compose -p safeconduct-dev run --rm extension-offline node store/render.mjs
// Popup pictures come from the 0.3 prototype (assets/popup-prototype.html, the same look and
// copy as the built popup) with example data, so the listing shows no test names.
// Everything is drawn offline from files in store/; output in store/out/.
import { chromium } from "@playwright/test";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "out");
const parts = join(out, "parts");
mkdirSync(parts, { recursive: true });

const markPath = readFileSync(join(here, "..", "src/icons/mark-tile.svg"), "utf8").match(/<path[^>]* d="([^"]+)"/)[1];
const fonts = [400, 500, 600, 700]
  .map((w) => `@font-face{font-family:"Plus Jakarta Sans";font-weight:${w};src:url("${pathToFileURL(join(here, "assets/fonts", `plus-jakarta-sans-latin-${w}-normal.woff2`))}") format("woff2")}`)
  .join("\n");

const browser = await chromium.launch();

// ---- 1. popup pictures from the prototype, at 2x ----
const proto = await browser.newPage({ viewport: { width: 1400, height: 2400 }, deviceScaleFactor: 2 });
await proto.route(/fonts\.googleapis|fonts\.gstatic/, (r) => r.abort());
await proto.goto(pathToFileURL(join(here, "assets/popup-prototype.html")).href);
await proto.addStyleTag({ content: fonts + `\n.popup{box-shadow:none;border:0;border-radius:0}` });
async function popupShot(name, setup) {
  await proto.evaluate(({ setup, markPath }) => {
    // eslint-disable-next-line no-new-func
    new Function("S", "render", setup)(window.__S, window.__render);
    document.querySelectorAll("#popup .top .mark").forEach((m) => {
      m.setAttribute("viewBox", "0 0 240 240");
      m.innerHTML = `<path fill="currentColor" d="${markPath}"/>`;
    });
  }, { setup, markPath });
  await proto.evaluate(() => document.fonts.ready);
  await proto.locator("#popup").screenshot({ path: join(parts, `${name}.png`) });
}
// expose the prototype's state and render to the page
await proto.evaluate(() => { window.__S = S; window.__render = render; }); // eslint-disable-line no-undef
const base = `S.marks=false;S.theme="dark";S.ks="connection";S.bal="24.80";S.spent=0.0061;S.enabled=true;S.file="none";S.kp="balanced";`;
const recent = `S.recent=[
 {h:"tickets.example-events.com",d:"reCAPTCHA v2 · SolveCaptcha",p:"$0.000605",t:"just now"},
 {h:"checkout.example-shop.com",d:"Turnstile · DraxonCloud",p:"$0.00075",t:"4 min ago"},
 {h:"accounts.example.org",d:"hCaptcha · NoneCap",p:"$0.00256",t:"1 h ago"}];`;
await popupShot("popup-solved", base + recent + `S.view="main";S.policy=null;S.types={rv2:true,rv2e:true,rv3:true,rv3e:true,hc:true,ts:true};S.saved=false;
  S.page={host:"tickets.example-events.com",st:"solved",type:"rv2",prov:"SolveCaptcha",price:"$0.000605"};render();`);
await popupShot("popup-settings", base + `S.view="settings";S.policy="cheapest";S.saved=true;S.types={rv2:true,rv2e:true,rv3:true,rv3e:false,hc:true,ts:true};render();`);
await popupShot("popup-types", base + `S.view="settings";S.policy="cheapest";S.saved=true;S.types={rv2:true,rv2e:true,rv3:true,rv3e:false,hc:false,ts:true};render();
  document.querySelector("#popup .sec").style.display="none";`);
await popupShot("popup-skipped", base + recent + `S.view="main";S.policy="cheapest";S.types={rv2:true,rv2e:true,rv3:true,rv3e:false,hc:false,ts:true};S.saved=true;
  S.page={host:"accounts.example.org",st:"skipped",type:"hc"};render();`);

// ---- 2. compositions at their exact store sizes ----
const comp = readFileSync(join(here, "compose.html"), "utf8").replace("/*FONTS*/", fonts).replaceAll("%MARK%", markPath).replaceAll("%PARTS%", pathToFileURL(parts).href);
const htmlFile = join(out, "parts", "compose.html");
writeFileSync(htmlFile, comp);
const sizes = {
  "screenshot-1-solves": [1280, 800], "screenshot-2-routing": [1280, 800], "screenshot-3-types": [1280, 800],
  "screenshot-4-scripts": [1280, 800], "screenshot-5-one-balance": [1280, 800],
  "promo-small-440x280": [440, 280], "promo-marquee-1400x560": [1400, 560],
};
for (const [name, [w, h]] of Object.entries(sizes)) {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  await p.goto(`${pathToFileURL(htmlFile).href}#${name}`);
  await p.evaluate(() => document.fonts.ready);
  await p.waitForLoadState("load");
  // JPEG: the store wants no alpha channel.
  await p.screenshot({ path: join(out, `${name}.jpg`), type: "jpeg", quality: 92 });
  await p.close();
}
// store icon: 128x128, the mark 96x96 with 16 px of transparent space around (the store's guidelines)
const icon = await browser.newPage({ viewport: { width: 128, height: 128 } });
const tile = readFileSync(join(here, "..", "src/icons/mark-tile.svg"), "utf8").replace("<svg ", '<svg style="position:absolute;left:16px;top:16px;width:96px;height:96px" ');
await icon.setContent(`<body style="margin:0;background:transparent">${tile}</body>`);
await icon.waitForLoadState("load");
await icon.screenshot({ path: join(out, "store-icon-128.png"), omitBackground: true });
await browser.close();
console.log("written to store/out/");
