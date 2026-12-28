// Packs dist/ into the two release files:
//   release/safeconduct-extension-<version>.zip        the file users unpack and load; its manifest has
//                                                      the `key` that gives the extension its one id
//   release/safeconduct-extension-<version>-store.zip  for a browser store's upload: the same without `key`
//                                                      (a store gives the extension its own key and id)
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseProblem, storeManifest } from "./variant.ts";

const root = new URL("..", import.meta.url).pathname;
const { version } = JSON.parse(readFileSync(`${root}package.json`, "utf8"));

if (!existsSync(`${root}dist/manifest.json`)) throw new Error("dist/ is missing: build first");
const json = (file) => JSON.parse(readFileSync(`${root}dist/${file}`, "utf8"));
const manifest = json("manifest.json");
const problem = releaseProblem(manifest, json("config.json"));
if (problem) throw new Error(`dist/ is not a release build: ${problem}. Run \`make build\` without DASHBOARD or API first`);

function pack(folder, name) {
  const out = `${root}release/${name}`;
  rmSync(out, { force: true });
  execFileSync("zip", ["-r", "-X", "-q", out, "."], { cwd: folder, stdio: "inherit" });
  console.log(execFileSync("zip", ["-sf", out], { encoding: "utf8" }).trim());
}

mkdirSync(`${root}release`, { recursive: true });
pack(`${root}dist`, `safeconduct-extension-${version}.zip`);

const staging = mkdtempSync(join(tmpdir(), "safeconduct-store-"));
try {
  cpSync(`${root}dist`, staging, { recursive: true });
  const forStore = storeManifest(manifest);
  if ("key" in forStore) throw new Error("the store manifest still has a key");
  writeFileSync(join(staging, "manifest.json"), JSON.stringify(forStore, null, 2) + "\n");
  pack(staging, `safeconduct-extension-${version}-store.zip`);
} finally {
  rmSync(staging, { recursive: true, force: true });
}
