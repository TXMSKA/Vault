import { VaultClientError } from "../../client/src/index.ts";
import type { Client } from "../../client/src/types.ts";
import { copy, yes } from "./copy.ts";
import { encodeQr, qrLines } from "./qr.ts";
import { proven } from "./proof.ts";
import { visible } from "./run.ts";
import type { CliIO } from "./main.ts";
/** How long `pair` waits for the phone to set its half of unlocking. */
export const UNLOCK_WAIT_MS = 2 * 60 * 1000;
const unlockWords = { on: ["unlocks Vault", "desbloquea Vault"], ready: ["unlock waits to be turned on", "el desbloqueo espera activación"], off: ["does not unlock Vault", "no desbloquea Vault"] } as const;
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const minutes = (until: string) => Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 60000));
/** The phones that approve requests for this vault, one per line: the id to remove it by, its name, when it was paired and last seen, and whether it unlocks Vault. */
export async function listPhones(api: Client, io: CliIO) {
  const phones = await api.remote.phones();
  if (!phones.length) { io.write(copy("No phones are paired. Pair one with: vault phones pair", "No hay celulares vinculados. Para vincular uno: vault phones pair")); return; }
  for (const phone of phones) io.write(`${phone.id} | ${visible(phone.name)} | ${copy("paired", "vinculado")} ${phone.pairedAt} | ${copy("last seen", "visto por última vez")} ${phone.lastSeen} | ${copy(unlockWords[phone.unlock][0], unlockWords[phone.unlock][1])}`);
}
/**
 * Pairs a phone the way the app does: the same link as a QR, the 12-character code, and the address of the phone app. The person's proof is asked first, because a
 * paired phone can approve requests. Ctrl+C (or `stop`) cancels the pairing at the service. In a terminal it then offers to let the phone unlock Vault.
 */
export async function pairPhone(api: Client, io: CliIO, stop?: AbortSignal, wait: (ms: number) => Promise<void> = pause) {
  const typed: { password?: string } = {};
  const before = new Set((await api.remote.phones()).map(phone => phone.id));
  const started = await proven(io, proof => api.remote.pairStart(proof), typed);
  let paired = false;
  const address = new URL(started.link).origin;
  io.write(copy("Scan this code with the phone camera, or open the address on the phone and type the code.", "Escanear este código con la cámara del celular, o abrir la dirección en el celular y escribir el código."));
  for (const line of qrLines(encodeQr(started.link))) io.write(line);
  io.write(copy(`Address: ${address}`, `Dirección: ${address}`));
  io.write(copy(`Code: ${started.code}`, `Código: ${started.code}`));
  io.write(copy(`This code works for ${minutes(started.expiresAt)} min on ${visible(started.computer)}. Press Ctrl+C to cancel.`, `Este código sirve durante ${minutes(started.expiresAt)} min en ${visible(started.computer)}. Ctrl+C cancela.`));
  const controller = new AbortController(), onStop = () => controller.abort();
  process.on("SIGINT", onStop); stop?.addEventListener("abort", onStop, { once: true });
  try {
    for (;;) {
      if (controller.signal.aborted || stop?.aborted) { await api.remote.pairCancel(started.id).catch(() => undefined); io.write(copy("Pairing cancelled. No phone was paired.", "Se canceló la vinculación. No se vinculó ningún celular.")); return 1; }
      const result = await api.remote.pairWait(started.id);
      if (result.state === "paired") { io.write(copy(`Phone paired: ${visible(result.phone ?? "-")}. It can now approve requests.`, `Celular vinculado: ${visible(result.phone ?? "-")}. Ya puede aprobar pedidos.`)); paired = true; break; }
      if (result.state === "expired") { io.write(copy("The code expired before a phone used it. Run vault phones pair again.", "El código venció antes de que un celular lo usara. Ejecutar vault phones pair otra vez.")); return 1; }
      if (result.state === "failed") throw new VaultClientError("unavailable");
      await wait(1000);
    }
  } finally { process.off("SIGINT", onStop); }
  const phone = paired && io.isTTY() ? (await api.remote.phones()).find(row => !before.has(row.id)) : undefined;
  if (phone) await offerUnlock(api, io, phone.id, typed, stop, wait);
  return 0;
}
/** After a pairing: whether this phone may unlock Vault. The phone sets its half first; Ctrl+C ends only this step. */
async function offerUnlock(api: Client, io: CliIO, id: string, typed: { password?: string }, stop: AbortSignal | undefined, wait: (ms: number) => Promise<void>) {
  if (!yes(await io.ask(copy("Let this phone unlock Vault? (y/n): ", "¿Permitir que este celular desbloquee Vault? (s/n): ")))) return;
  io.write(copy("On the phone, turn on Unlock Vault. Press Ctrl+C to skip this step.", "Activar «Desbloquear Vault» en el celular. Ctrl+C omite este paso."));
  const controller = new AbortController(), onStop = () => controller.abort();
  process.on("SIGINT", onStop); stop?.addEventListener("abort", onStop, { once: true });
  try {
    for (const end = Date.now() + UNLOCK_WAIT_MS; ;) {
      if (controller.signal.aborted || stop?.aborted || Date.now() >= end) { io.write(copy(`Unlock was not turned on. It can be turned on later with: vault phones unlock ${id}`, `El desbloqueo no se activó. Se puede activar después con: vault phones unlock ${id}`)); return; }
      const phone = (await api.remote.phones()).find(row => row.id === id); if (!phone) return;
      if (phone.unlock !== "off") break;
      await wait(1000);
    }
  } finally { process.off("SIGINT", onStop); }
  await unlockPhone(api, io, id, true, typed.password);
}
/** Lets a phone unlock Vault, with the master password, or takes that away, which needs nothing: it only takes power away. */
export async function unlockPhone(api: Client, io: CliIO, id: string, on: boolean, typed?: string) {
  const phone = (await api.remote.phones()).find(row => row.id === id);
  if (!phone) throw new VaultClientError("not_found");
  if (!on) { await api.remote.phoneUnlock(id); io.write(copy(`Phone ${visible(phone.name)} can no longer unlock Vault.`, `El celular ${visible(phone.name)} ya no puede desbloquear Vault.`)); return; }
  if (phone.unlock === "off") throw new VaultClientError("not_ready");
  if (!typed && !io.isTTY()) throw new VaultClientError("terminal_required");
  await api.remote.phoneUnlock(id, typed || await io.ask(copy("Master password: ", "Contraseña maestra: ")));
  io.write(copy(`Phone ${visible(phone.name)} can now unlock Vault.`, `El celular ${visible(phone.name)} ya puede desbloquear Vault.`));
}
/** Gives a phone or tablet the person's own name. It takes no proof: it changes no power. */
export async function renamePhone(api: Client, io: CliIO, id: string, name: string) {
  const before = (await api.remote.phones()).find(phone => phone.id === id)?.name;
  if (before === undefined) throw new VaultClientError("not_found");
  await api.remote.phoneRename(id, name);
  io.write(copy(`${visible(before)} is now ${visible(name.trim())}.`, `${visible(before)} ahora se llama ${visible(name.trim())}.`));
}
/** Takes a phone away, so it can no longer approve requests. Removing needs no proof: it only takes power away. */
export async function removePhone(api: Client, io: CliIO, id: string) {
  const name = (await api.remote.phones()).find(phone => phone.id === id)?.name;
  if (name === undefined) throw new VaultClientError("not_found");
  await api.remote.phoneRemove(id);
  io.write(copy(`Phone ${visible(name)} was removed. It can no longer approve requests.`, `Se quitó el celular ${visible(name)}. Ya no puede aprobar pedidos.`));
}
