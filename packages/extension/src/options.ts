// The extension's own page of settings: drawing 6.
import { h, div } from "../../app/src/renderer/dom.ts";
import { appIcon, icon } from "../../app/src/renderer/icons.ts";
import type { IconName } from "../../app/src/renderer/icons.ts";
import { toggle } from "../../app/src/renderer/parts.ts";
import { fadeOut } from "../../app/src/renderer/motion.ts";
import { ask, browserLanguage, speak, t } from "./page.ts";
import { BROWSER_NAMES } from "./i18n.ts";

const root = document.getElementById("op")!;
speak(browserLanguage());
let browser = "chromium", only = false, can = true;

/** The browser's own saving of passwords, reached through a permission asked for when it is turned on. */
const saving = () => chrome.privacy?.services?.passwordSavingEnabled;
async function read() {
  const granted = await chrome.permissions.contains({ permissions: ["privacy"] });
  if (!granted || !saving()) { only = false; can = !granted || !!saving(); return; }
  const setting = await saving().get({});
  only = setting.value === false && setting.levelOfControl === "controlled_by_this_extension";
  can = setting.levelOfControl === "controlled_by_this_extension" || setting.levelOfControl === "controllable_by_this_extension";
}
async function set(on: boolean) {
  if (on) {
    // Asked for in the press itself, as the browser only asks the person then.
    if (!await chrome.permissions.request({ permissions: ["privacy"] })) return;
    await read(); if (can) await saving().set({ value: false });
  } else await saving()?.clear({});
  await read(); await draw();
}
const line = (glyph: IconName, title: string, sub: string | undefined, control: Node) => div("v-s", div("v-gi", icon(glyph, 18)), div("v-tx", h("strong", { title }, title), sub ? h("span", { title: sub }, sub) : null), control);
function sites(caption: string, glyph: IconName, key: "paused" | "never", hosts: string[]): Node[] {
  if (!hosts.length) return [];
  return [h("h2", { class: "v-cap" }, caption), div("v-card", ...hosts.map(host => {
    const remove: HTMLButtonElement = h("button", { class: "v-quiet danger", type: "button", "aria-label": `${t("remove")} ${host}`, onclick: async () => {
      fadeOut(remove.closest(".v-s"));
      const stored = await chrome.storage.local.get({ [key]: [] });
      await chrome.storage.local.set({ [key]: stored[key].filter((item: string) => item !== host) });
    } }, t("remove"));
    return line(glyph, host, undefined, remove);
  }))];
}
async function draw() {
  const { paused, never } = await chrome.storage.local.get({ paused: [], never: [] });
  root.replaceChildren(
    h("header", { class: "oh" }, appIcon(32), div("tx", h("b", { class: "big" }, "Vault"), h("span", {}, t("subtitle")))),
    h("h2", { class: "v-cap" }, t("browser")),
    div("v-card", line("key", t("onlyVault"), t(can ? "onlyVaultLine" : "cannotChange", { browser: BROWSER_NAMES[browser] ?? "Chromium" }), toggle(t("onlyVault"), only, !can, on => { void set(on); }))),
    ...sites(t("paused"), "eyeOff", "paused", paused), ...sites(t("neverSave"), "globe", "never", never));
}
async function begin() {
  const answer = await ask("state");
  if (answer.language) speak(answer.language);
  browser = answer.browser ?? browser;
  await read(); await draw();
}
chrome.storage.onChanged.addListener((_changes: unknown, area: string) => { if (area === "local") void draw(); });
void begin();
