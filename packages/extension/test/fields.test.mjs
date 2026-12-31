// Field finding over the saved forms: an input with data-kind must be found as that kind, and no other input may be found.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "./dom.mjs";

let api;
globalThis.window = { scrollX: 0, scrollY: 0 };
globalThis.__vaultUnit = found => { api = found; };
new Function(stripTypeScriptTypes(readFileSync(new URL("../src/content.ts", import.meta.url), "utf8")))();
assert.ok(api, "the content script hands its finding over outside a browser");

let checks = 0;
const forms = readdirSync(new URL("./forms/", import.meta.url)).filter(name => name.endsWith(".html")).sort();
assert.ok(forms.length >= 30);
for (const name of forms) {
  const document = parse(readFileSync(new URL(`./forms/${name}`, import.meta.url), "utf8"));
  globalThis.document = document;
  const roots = api.roots(document);
  const found = new Map(api.find(roots).map(field => [field.input, field.kind]));
  const inputs = roots.flatMap(root => root.querySelectorAll("input"));
  const describe = kinds => kinds.map((kind, at) => `${at}:${kind ?? "-"}`).join(" ");
  assert.equal(describe(inputs.map(input => found.get(input))), describe(inputs.map(input => input.getAttribute("data-kind") ?? undefined)), name);
  checks += inputs.length;
}
console.log(`Extension fields: ${checks} inputs in ${forms.length} forms judged as written.`);
