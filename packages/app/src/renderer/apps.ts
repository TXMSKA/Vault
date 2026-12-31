import type { AppView, ApprovalRule, AutomaticApproval } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { house } from "./house-words.ts";
import { icon } from "./icons.ts";
import { familyOf } from "./kinds.ts";
import { confirm } from "./overlays.ts";
import { button } from "./parts.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** This window's own app: it is never offered for revoking, or Vault would lock itself out. */
export const OWN_APP = "vault-app";
/** The most approvals given by Vault itself that the category shows, newest first. */
const HISTORY_ROWS = 20;
/**
 * Apps, in Settings: the apps that registered with Vault (what `vault apps` lists), the ones that wait first with Allow, then those with access, then the revoked ones,
 * each with its status and the kinds of entry it may read; an allowed one has Revoke, always in sight, and it asks first. Under an app, the requests it was allowed
 * for always, each with its own Revoke; after the apps, what Vault approved by itself. The list stays hidden until the service has answered.
 */
export function appsSection(context: Context, hooks: { failed(code: string): void; listed?(granted: number): void }): HTMLElement {
  const { t, state } = context, words = house(state.language);
  let apps: AppView[] = [], rules: ApprovalRule[] = [], history: AutomaticApproval[] = [], active = true, working = false;
  const root = div("settings-apps v-stack");
  root.hidden = true;
  const kindsOf = (app: AppView) => [...new Set(app.kinds.map(kind => t.kindName(familyOf(kind))))].join(", ");
  async function change(work: () => Promise<{ ok: true } | { ok: false; code: string }>) {
    if (working) return;
    working = true;
    try {
      const result = await work().catch(() => ({ ok: false as const, code: "unavailable" }));
      if (!active) return;
      if (result.ok) await load(); else hooks.failed(result.code);
    } finally { working = false; }
  }
  async function revoke(app: AppView) {
    const name = app.name || app.id;
    if (!await confirm(t, { title: t.appRevokeTitle, body: t.appRevokeBody(name), yes: t.appRevoke, danger: true, glyph: "layers", solid: true })) return;
    await change(() => bridge.appRevoke({ id: app.id }));
  }
  const ruleRow = (rule: ApprovalRule) => {
    const detail = [rule.detail, rule.app.name].filter(Boolean).join(" · ");
    return div("v-s sub rule-row", div("v-tx", h("strong", { title: rule.title }, rule.title), h("span", { title: detail }, detail)),
      h("button", { class: "v-quiet danger", type: "button", "aria-label": `${t.appRevoke}: ${rule.title}`, onclick: () => { void change(() => bridge.revokeApprovalRule({ id: rule.id })); } }, t.appRevoke));
  };
  function card(app: AppView): HTMLElement {
    // The Vault extension in a browser: its name already says which one, so its id is not shown. The ids are BROWSERS of vault-client, which this window only takes types from.
    const browser = app.kind === "app" && /^browser-(edge|chrome|opera|brave|vivaldi|chromium)$/.test(app.id);
    const name = app.name || app.id || t.appUnnamed, line = [browser ? "" : app.id, t.appStatus(app.status), kindsOf(app)].filter(Boolean).join(" · ");
    const control = app.status === "granted"
      ? h("button", { class: "v-quiet danger revoke", type: "button", "aria-label": t.appRevokeFrom(name), onclick: () => { void revoke(app); } }, t.appRevoke)
      : button(t.appAllow, { label: t.appAllowFor(name), primary: app.status === "pending", onclick: () => { void change(() => bridge.appAllow({ id: app.id })); } });
    const always = rules.filter(rule => rule.app.id === app.id);
    return div("v-card app-row",
      div("v-s", div("v-gi", icon(app.kind === "agent" ? "bot" : browser ? "globe" : "layers", 18)), div("v-tx", h("strong", { title: name }, name), h("span", { "data-status": app.status, title: line }, line)), control),
      ...always.length ? [h("p", { class: "v-cap inside" }, words.alwaysAllowed), ...always.map(ruleRow)] : []);
  }
  function group(title: string, list: HTMLElement[]) { return list.length ? [h("h3", { class: "v-cap" }, title), div("v-cards", ...list)] : []; }
  const time = (iso: string) => { const at = Date.parse(iso); return Number.isNaN(at) ? "" : new Date(at).toLocaleString(state.language, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); };
  function paint() {
    // Vault itself is no app with access: nothing can be done with it here.
    const of = (status: string) => apps.filter(app => app.status === status && app.id !== OWN_APP).map(card);
    const orphans = rules.filter(rule => !apps.some(app => app.id === rule.app.id));
    root.replaceChildren(
      ...group(words.appsAsking, of("pending")), ...group(words.appsAllowed, of("granted")), ...group(words.appsRevoked, apps.filter(app => app.status !== "pending" && app.status !== "granted").map(card)),
      ...orphans.length ? [h("h3", { class: "v-cap" }, words.alwaysAllowed), div("v-card", ...orphans.map(ruleRow))] : [],
      ...history.length ? [h("h3", { class: "v-cap" }, words.automaticTitle), div("v-card", ...history.slice(0, HISTORY_ROWS).map(entry => {
        const what = [entry.app.name, entry.detail, time(entry.at), entry.outcome === "limit" ? words.automaticLimit : ""].filter(Boolean).join(" · ");
        return div("v-s history-row", div("v-tx", h("strong", { title: entry.action }, entry.action), h("span", { title: what }, what)));
      }))] : []);
    hooks.listed?.(apps.filter(app => app.status === "granted" && app.id !== OWN_APP).length);
  }
  async function load() {
    const ask = <T,>(call: () => Promise<T>) => Promise.resolve().then(call).catch(() => undefined);
    const [result, held, given] = await Promise.all([ask(() => bridge.apps()), ask(() => bridge.approvalRules()), ask(() => bridge.automaticApprovals())]);
    if (!active || !result?.ok) return;
    apps = result.apps; rules = held?.ok ? held.rules : []; history = given?.ok ? given.entries : []; root.hidden = false; paint();
  }
  // An app registers while the person is elsewhere: coming back to the window reads the list again.
  const back = () => { if (!working) void load(); };
  window.addEventListener("focus", back);
  view.leave(() => { active = false; window.removeEventListener("focus", back); });
  void load();
  return root;
}
