import { div, h } from "./dom.ts";
import { openErase } from "./erase.ts";
import { house } from "./house-words.ts";
import { busy, button, centred, field, heading, lead, notice, reason } from "./parts.ts";
import { bridge, flow, go, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** A new master password with the recovery key, for a vault whose password is forgotten. */
export function recoveryUnlock({ state, t }: Context): HTMLElement {
  const key = field({ label: t.recoveryKey, name: "recovery", mono: true, autocomplete: "off", t });
  const password = field({ label: t.newPassword, name: "new-password", mono: true, secret: true, reveal: true, hint: t.passwordRange, autocomplete: "new-password", t });
  const repeat = field({ label: t.repeatIt, name: "repeat", mono: true, secret: true, autocomplete: "new-password", t });
  const failure = div("slot");
  const root = centred(420, div("heads", heading(t.recoveryUnlockTitle, 22), lead(t.recoveryUnlockBody)), key.root, password.root, repeat.root, notice("info", t.recoveryUnlockNotice), failure,
    div("actions", button(t.back, { onclick: () => go(() => { flow.unlock = "locked"; }) }), div("fill"), button(t.unlock, { primary: true, type: "submit" })),
    // The way out without the key: it is erased only after the screen that asks for it.
    div("v-erasefoot", h("button", { class: "v-quiet danger", type: "button", onclick: () => openErase("locked") }, house(state.language).eraseWithout)));
  root.querySelector("form")!.addEventListener("submit", async () => {
    const typed = key.input.value.trim(), first = password.input.value;
    key.error(); password.error(); repeat.error(); failure.replaceChildren();
    if (!typed) { key.input.focus(); return; }
    if (first.length < 15 || first.length > 128) { password.error(t.passwordShort); password.input.focus(); return; }
    if (first !== repeat.input.value) { repeat.error(t.passwordMismatch); repeat.input.focus(); return; }
    const result = await busy(root, () => bridge.recover({ recovery: typed, password: first }));
    if (!result.ok) {
      if (result.code === "locked") key.error(t.recoveryWrong); else failure.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
      key.input.focus(); await view.sync(); return;
    }
    key.input.value = ""; password.input.value = ""; repeat.input.value = "";
    go(() => { flow.setup = { recovery: result.recovery, restored: true }; flow.unlock = "locked"; }); await view.sync();
  });
  queueMicrotask(() => key.input.focus());
  return root;
}
