// Draws the extension's PNG icons from SafeConduct's mark (src/icons/*.svg) with the
// toolbox's Chromium. Run `make icons` after the mark changes; the PNGs are committed,
// so a build needs no browser.
//   16, 32 px        the mark's small cut on its round tile (the toolbar; the dots blur below 18 px)
//   48, 128 px       the dotted mark on its square tile
//   16, 32 px "-off" the toolbar's icon on a grey tile, shown while the extension is switched off
import { chromium } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";

const dir = new URL("../src/icons/", import.meta.url);
const TILE = "#121711";
const GREY = "#8a8f8a";
const icons = [
  { size: 16, file: "mark-round.svg" },
  { size: 32, file: "mark-round.svg" },
  { size: 48, file: "mark-tile.svg" },
  { size: 128, file: "mark-tile.svg" },
  { size: 16, file: "mark-round.svg", off: true },
  { size: 32, file: "mark-round.svg", off: true },
];

const browser = await chromium.launch();
for (const { size, file, off } of icons) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
  let svg = readFileSync(new URL(file, dir), "utf8");
  if (off) {
    if (!svg.includes(`fill="${TILE}"`)) throw new Error(`${file}: the tile's colour is not ${TILE}`);
    svg = svg.replace(`fill="${TILE}"`, `fill="${GREY}"`);
  }
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  const name = `icon-${size}${off ? "-off" : ""}.png`;
  writeFileSync(new URL(name, dir), await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } }));
  await page.close();
  console.log(`src/icons/${name} from ${file}`);
}
await browser.close();
