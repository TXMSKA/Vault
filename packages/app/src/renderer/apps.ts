import type { AppView } from "../shared/api.js";
import { div, h } from "./dom.ts";
import { icon } from "./icons.ts";
import { familyOf } from "./kinds.ts";
import { confirm } from "./overlays.ts";
import { button } from "./parts.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** This window's own app: it is never offered for revoking, or Vault would lock itself out. */
export const OWN_APP = "vault-app";
/**
 * Apps, in Settings: a card with the count that opens and closes, closed at first since the list can be long. Inside, one row per app that registered with Vault (what `vault apps` lists): its name, its id, whether it is allowed,
 * pending or revoked, and the kinds of entry it may read. An app that waits, or was revoked, has Allow; an allowed one has Revoke, red text on the row that shows while the
 * pointer or the keyboard is on it, and it asks first. The card stays hidden until the service has answered.
 */
export function appsSection(context: Context, hooks: { failed(code: string): void }): HTMLElement {
  const { t } = context;
  let apps: AppView[] = [], active = true, working = false, open = false;
  const title = h("span", { class: "phones-title" }, h("strong", { class: "strong" }, t.appsTitle));
  const head = h("button", { class: "settings-row fold", type: "button", onclick: () => { open = !open; fold(); } }, h("span", { class: "scopy" }, title, h("span", { class: "line" }, t.appsBody)), icon("chevronDown", 16));
  const rows = div("fold-rows"), list = div("fold-list", rows), root = div("settings-card settings-apps", head, list);
  const fold = () => { head.setAttribute("aria-expanded", String(open)); list.classList.toggle("open", open); list.inert = !open; };
  fold();
  root.hidden = true;
  const kindsOf = (app: AppView) => [...new Set(app.kinds.map(kind => t.kindName(familyOf(kind))))].join(", ");
  async function change(app: AppView, work: () => ReturnType<typeof bridge.appAllow>) {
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
    await change(app, () => bridge.appRevoke({ id: app.id }));
  }
  function paint() {
    title.replaceChildren(h("strong", { class: "strong" }, t.appsTitle), ...apps.length ? [h("span", { class: "badge" }, String(apps.length))] : []);
    rows.replaceChildren(...apps.map(app => {
      const name = app.name || app.id || t.appUnnamed, kinds = kindsOf(app), line = [app.id, t.appStatus(app.status), kinds].filter(Boolean).join(" · ");
      const control = app.id === OWN_APP ? null : app.status === "granted"
        ? h("button", { class: "revoke", type: "button", "aria-label": t.appRevokeFrom(name), onclick: () => { void revoke(app); } }, t.appRevoke)
        : button(t.appAllow, { label: t.appAllowFor(name), onclick: () => { void change(app, () => bridge.appAllow({ id: app.id })); } });
      return div("settings-row app-row phone-row", div("appicon", icon(app.kind === "agent" ? "bot" : "layers", 18)),
        div("sigtext", h("strong", { class: "strong", title: name }, name), h("span", { class: "line", "data-status": app.status, title: line }, line)), control);
    }));
  }
  async function load() {
    const result = await Promise.resolve().then(() => bridge.apps()).catch(() => undefined);
    if (!active || !result?.ok) return;
    apps = result.apps; root.hidden = false; paint();
  }
  // An app registers while the person is elsewhere: coming back to the window reads the list again.
  const back = () => { if (!working) void load(); };
  window.addEventListener("focus", back);
  view.leave(() => { active = false; window.removeEventListener("focus", back); });
  void load();
  return root;
}
