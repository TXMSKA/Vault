import { div, h } from "./dom.ts";
import { dialogBox } from "./overlays.ts";
import { busy, button, field, notice, reason } from "./parts.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";
/**
 * Changing the master password, in the board's dialog: the current one and the new one typed twice. Windows Hello is not offered, because the password being replaced is the proof.
 * Everything typed goes to the service and nowhere else, and is wiped from the fields as soon as it has been sent. `done` is told once the password has changed.
 */
export function openChangePassword({ t }: Context, done: () => void): void {
  const current = field({ label: t.passwordCurrent, name: "current", mono: true, secret: true, reveal: true, autocomplete: "current-password", t });
  const next = field({ label: t.passwordNew, name: "next", mono: true, secret: true, reveal: true, hint: t.passwordRange, autocomplete: "new-password", t });
  const again = field({ label: t.passwordNewRepeat, name: "again", mono: true, secret: true, autocomplete: "new-password", t }), slot = div("slot");
  const close = () => view.modal(undefined);
  const { root, dialog } = dialogBox({ title: t.passwordChangeTitle, glyph: "keyRound", onescape: close }, [h("p", { class: "lead" }, t.passwordChangeBody), current.root, next.root, again.root, slot],
    [button(t.cancel, { onclick: close }), button(t.passwordChangeSubmit, { primary: true, type: "submit" })]);
  const wipe = () => { current.input.value = ""; next.input.value = ""; again.input.value = ""; };
  dialog.addEventListener("submit", async () => {
    const old = current.input.value, fresh = next.input.value, repeated = again.input.value;
    current.error(); next.error(); again.error(); slot.replaceChildren();
    if (!old) { current.input.focus(); return; }
    if (fresh.length < 15 || fresh.length > 128) { next.error(t.passwordShort); next.input.focus(); return; }
    if (repeated !== fresh) { again.error(t.passwordMismatch); again.input.focus(); return; }
    if (fresh === old) { next.error(t.passwordSame); next.input.focus(); return; }
    const result = await busy(dialog, () => bridge.changePassword({ current: old, next: fresh, confirm: repeated }).catch(() => ({ ok: false as const, code: "unavailable" })));
    if (result.ok) { wipe(); close(); done(); await view.sync().catch(() => undefined); return; }
    current.input.value = "";
    if (result.code === "wrong_password") { current.error(t.passwordWrong); current.input.focus(); }
    else if (result.code === "password_same") { next.error(t.passwordSame); next.input.focus(); }
    else if (result.code === "password_mismatch") { again.error(t.passwordMismatch); again.input.focus(); }
    else slot.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
  });
  view.modal(root); queueMicrotask(() => current.input.focus());
}
