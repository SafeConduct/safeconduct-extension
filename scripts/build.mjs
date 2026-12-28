// Builds the extension into dist/ and the two helper packages into packages/*/dist.
//
//   node scripts/build.mjs                    the release build
//   DASHBOARD=http://localhost:3000 [API=http://localhost:8080] node scripts/build.mjs
//                                             a development build (see scripts/variant.ts)
//   node scripts/build.mjs --out <folder>     only the extension, into another folder
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { variant } from "./variant.ts";

const root = new URL("..", import.meta.url).pathname;
const outArg = process.argv.indexOf("--out");
const dist = outArg === -1 ? `${root}dist` : resolve(process.argv[outArg + 1] ?? "");
const { version } = JSON.parse(readFileSync(`${root}package.json`, "utf8"));
const read = (file) => readFileSync(`${root}src/${file}`, "utf8");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

// One plain script per part: no modules, no code loaded at run time, readable output.
await build({
  absWorkingDir: root,
  entryPoints: ["src/background.ts", "src/content.ts", "src/hook.ts", "src/popup.ts"],
  outdir: dist,
  bundle: true,
  format: "iife",
  target: ["chrome111", "firefox128"],
  legalComments: "none",
  logLevel: "warning",
});

const { manifest, config, development } = variant(JSON.parse(read("manifest.json")), JSON.parse(read("config.json")), version, {
  dashboard: process.env["DASHBOARD"],
  api: process.env["API"],
});
writeFileSync(`${dist}/manifest.json`, JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(`${dist}/config.json`, JSON.stringify(config, null, 2) + "\n");

// The popup: its page with the mark's outline drawn in, its style sheet, its typeface.
const mark = / d="([^"]+)"/.exec(read("icons/mark-tile.svg"))?.[1];
if (!mark) throw new Error("src/icons/mark-tile.svg has no path");
writeFileSync(`${dist}/popup.html`, read("popup.html").replace("%MARK%", mark));
cpSync(`${root}src/popup.css`, `${dist}/popup.css`);
const font = `${root}node_modules/@fontsource/plus-jakarta-sans`;
mkdirSync(`${dist}/fonts`);
for (const weight of [400, 500, 600, 700]) {
  const file = `plus-jakarta-sans-latin-${weight}-normal.woff2`;
  cpSync(`${font}/files/${file}`, `${dist}/fonts/${file}`);
}
// The typeface's licence (SIL Open Font License) travels with it.
cpSync(`${font}/LICENSE`, `${dist}/fonts/LICENSE.txt`);

mkdirSync(`${dist}/icons`);
for (const icon of readdirSync(`${root}src/icons`).filter((name) => name.endsWith(".png"))) cpSync(`${root}src/icons/${icon}`, `${dist}/icons/${icon}`);
cpSync(`${root}LICENSE`, `${dist}/LICENSE`);

if (outArg === -1) {
  for (const name of ["playwright", "puppeteer"]) {
    rmSync(`${root}packages/${name}/dist`, { recursive: true, force: true });
    execFileSync("node_modules/.bin/tsc", ["-p", `packages/${name}/tsconfig.json`], { cwd: root, stdio: "inherit" });
  }
}
console.log(`built ${outArg === -1 ? "dist/" : dist} (extension ${version})${outArg === -1 ? " and packages/*/dist" : ""}`);
if (development) {
  console.log(`DEVELOPMENT BUILD, not for release: dashboard ${config.dashboardBase}, API ${config.apiBase}`);
  console.log(`  pages that may talk to the extension: ${manifest.externally_connectable.matches.join(", ")}`);
}
