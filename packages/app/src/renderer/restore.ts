import { div, h } from "./dom.ts";
import type { Dictionary } from "./i18n.ts";
import { busy, button, field, notice, reason } from "./parts.ts";
import { dialogBox } from "./overlays.ts";
import { bridge, view } from "./ui.ts";
import type { Context } from "./ui.ts";

/** The pieces both restores share: the backup's file name and the Choose button that opens the file dialog. `chosen` says whether a backup is waiting in the main process. */
export function backupPicker(t: Dictionary, after: () => void) {
  let chosen = false;
  const file = field({ name: "file", glyph: "fileArchive", placeholder: t.noFile, readonly: true, t, grow: true });
  file.input.setAttribute("aria-label", t.backupFile);
  const choose = button(t.choose, { onclick: async () => {
    file.error(); const result = await bridge.chooseBackup();
    if (result.ok) { chosen = true; file.input.value = result.name; file.input.classList.add("chosen"); after(); }
    else if (result.code !== "cancelled") file.error(result.code === "invalid_backup" ? t.backupInvalid : reason(t, result.code));
  } });
  return { file, choose, root: div("fg", h("label", { class: "label" }, t.backupFile), div("pick", file.root, choose)), chosen: () => chosen };
}

/**
 * Restore backup, in Settings, Data: the first-run restore's file and password, but the backup is merged into the open vault, as `vault restore` does.
 * It ends with the counts the command line prints, restored and duplicates; the master password is not touched.
 */
export function openRestoreInto({ t }: Context): void {
  let finished = false;
  const picker = backupPicker(t, () => password.input.focus());
  const password = field({ label: t.backupPassword, name: "backup-password", mono: true, secret: true, reveal: true, autocomplete: "off", t });
  const failure = div("slot"), outcome = div("slot");
  const finish = () => { view.modal(undefined); };
  const submit = button(t.restoreIntoAction, { primary: true, type: "submit" }), cancel = button(t.cancel, { onclick: finish });
  const { root, dialog } = dialogBox({ title: t.restoreIntoTitle, glyph: "fileArchive", onescape: finish }, [h("p", { class: "lead" }, t.restoreIntoBody), picker.root, password.root, notice("info", t.restoreIntoNotice), failure, outcome], [cancel, submit]);
  dialog.addEventListener("submit", async () => {
    if (finished) { finish(); return; }
    picker.file.error(); password.error(); failure.replaceChildren(); outcome.replaceChildren();
    if (!picker.chosen()) { picker.file.error(t.backupFirst); return; }
    const typed = password.input.value;
    if (typed.length < 15 || typed.length > 128) { password.error(t.backupWrong); password.input.focus(); return; }
    const result = await busy(dialog, () => bridge.restoreInto({ password: typed }).catch(() => ({ ok: false as const, code: "unavailable" })));
    if (!result.ok) {
      if (result.code === "wrong_backup_password") password.error(t.backupWrong);
      else if (result.code === "no_backup") picker.file.error(t.backupFirst);
      else failure.replaceChildren(notice("circleAlert", reason(t, result.code), "error"));
      password.input.focus(); return;
    }
    password.input.value = ""; finished = true;
    const done = notice("check", t.restoreIntoDone(result.counts.imported, result.counts.duplicates), "primary");
    done.setAttribute("role", "status"); outcome.replaceChildren(done);
    submit.querySelector("span")!.textContent = t.importDone; cancel.hidden = true; picker.choose.disabled = true; password.input.disabled = true;
    await view.sync().catch(() => undefined);
  });
  view.modal(root); queueMicrotask(() => picker.choose.focus());
}
