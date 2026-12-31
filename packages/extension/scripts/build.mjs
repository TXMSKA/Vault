// Builds the extension into build/extension: the unpacked folder a browser loads, and its ZIP. What it draws with is compiled from the window's own code, and
// only the files the extension reaches are copied. No download, no new dependency.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zip } from "../../../scripts/zip.mjs";

const here = resolve(dirname(fileURLToPath(import.meta.url)), ".."), repo = resolve(here, "../..");
export const PAGES = ["popup", "options", "list", "notice"];

/** 1.0.0-beta.8 becomes 1.0.0.8; a release without a beta comes after every beta of it. */
export function manifestVersion(version) {
  const found = /^(\d+\.\d+\.\d+)(?:-[a-z]+\.(\d+))?$/.exec(version);
  if (!found) throw new Error(`The version ${version} has no form a manifest takes.`);
  return `${found[1]}.${found[2] ?? 1000}`;
}

function files(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)]);
}

export function build(out = join(repo, "build", "extension"), compiled = join(repo, "build", "extension-js")) {
  rmSync(compiled, { recursive: true, force: true }); rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
  execFileSync(process.execPath, ["--max-old-space-size=2048", join(repo, "node_modules/typescript/bin/tsc"), "-p", join(here, "tsconfig.json"), "--outDir", compiled], { stdio: "inherit" });
  const put = (name, text) => { const to = join(out, name); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, text); };

  // The modules the worker and the pages reach, at the places they import each other from.
  const wanted = ["extension/src/worker.js", ...PAGES.map(page => `extension/src/${page}.js`)];
  for (let at = 0; at < wanted.length; at++) {
    const code = readFileSync(join(compiled, wanted[at]), "utf8");
    for (const [, from] of code.matchAll(/^\s*(?:import|export)\b[^;"']*?["'](\.{1,2}\/[^"']+)["']/gm)) {
      const next = posix.join(posix.dirname(wanted[at]), from);
      if (!wanted.includes(next)) wanted.push(next);
    }
    put(wanted[at], code);
  }

  // The content script is one plain file and cannot import: the mark's shape and colours are read from where they are kept.
  const keyhole = /const KEYHOLE = "([^"]+)"/.exec(readFileSync(join(repo, "packages/app/src/renderer/icons.ts"), "utf8"))?.[1];
  const [tile, brass] = [...readFileSync(join(repo, "assets/icon/vault-icon.svg"), "utf8").matchAll(/fill="(#[0-9a-f]{6})"/g)].map(found => found[1]);
  if (!keyhole || !tile || !brass) throw new Error("The mark was not found.");
  const rgb = [1, 3, 5].map(at => parseInt(brass.slice(at, at + 2), 16)).join(",");
  const values = { __KEYHOLE__: keyhole, __TILE__: tile, __BRASS__: brass, __FILLED__: `rgba(${rgb},0.14)`, __FILLED_EDGE__: `rgba(${rgb},0.45)` };
  put("content.js", readFileSync(join(compiled, "extension/src/content.js"), "utf8").replace(/__(?:KEYHOLE|TILE|BRASS|FILLED|FILLED_EDGE)__/g, name => values[name]));

  for (const page of PAGES) cpSync(join(here, "src", `${page}.html`), join(out, `${page}.html`));
  cpSync(join(here, "src/ext.css"), join(out, "ext.css"));
  cpSync(join(repo, "packages/app/src/renderer/app.css"), join(out, "app.css"));
  cpSync(join(repo, "packages/app/src/renderer/fonts"), join(out, "fonts"), { recursive: true });
  cpSync(join(here, "icons"), join(out, "icons"), { recursive: true });
  cpSync(join(here, "_locales"), join(out, "_locales"), { recursive: true });
  const version = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version;
  const manifest = JSON.parse(readFileSync(join(here, "manifest.json"), "utf8"));
  put("manifest.json", `${JSON.stringify({ ...manifest, version: manifestVersion(version), version_name: version }, null, 2)}\n`);
  rmSync(compiled, { recursive: true, force: true });

  const archive = join(out, `vault-extension-${manifestVersion(version)}.zip`);
  const list = files(out).sort();
  writeFileSync(archive, zip(list, out));
  return { out, archive, files: list.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const made = build();
  console.log(`Extension built: ${made.files} files in ${made.out}, ${existsSync(made.archive) ? statSync(made.archive).size : 0} bytes in ${made.archive}`);
}
