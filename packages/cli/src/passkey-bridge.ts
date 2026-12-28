import { createInterface } from "node:readline";
import type { Client } from "../../client/src/types.ts";
import { ASK_UNLOCKS } from "./ask.ts";
import { copy } from "./copy.ts";

/**
 * The bridge between Windows and Vault for passkeys. Vault's passkey provider (the small Windows program that Windows calls) starts
 * `vault passkey-bridge`, writes one request as a JSON line and reads one answer line:
 *   {"op":"create"|"get","request":"<base64 CTAP2 CBOR>"} -> {"state":"done","response":"<base64 CBOR>"} | {"state":"excluded"} | {"state":"cancelled"|"expired"} | {"error":"<code>"}
 *   {"op":"cache"} -> {"credentials":[{id,rpId,rpName,userId,userName,displayName}]}, the passkeys Windows may list (ids in base64url)
 *   {"op":"status"} -> {"locked":true|false}
 * A line "cancel" while a request waits gives it up: the card in Vault goes. A request that finds Vault locked waits for the person to unlock it in Vault's window,
 * when there is one (`viaApp`): Windows waits for the answer as long as it takes, or cancels. Nothing secret crosses here: the answers are signed in the service.
 */
export async function passkeyBridge(api: Client, input: NodeJS.ReadableStream, write: (line: string) => void, viaApp = false): Promise<number> {
  const lines = createInterface({ input, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const first = await lines.next(); if (first.done) return 2;
  let asked: { op?: unknown; request?: unknown };
  try { asked = JSON.parse(String(first.value)); } catch { write(JSON.stringify({ error: "invalid" })); return 2; }
  const answer = (value: unknown) => write(JSON.stringify(value));
  try {
    if (asked.op === "status") { answer({ locked: !(await api.status()).unlocked }); return 0; }
    if (asked.op === "cache") {
      answer({ credentials: (await api.passkeys.cache()).map(passkey => ({ id: passkey.credentialId, rpId: passkey.rpId, rpName: passkey.rpName, userId: passkey.userId, userName: passkey.userName, displayName: passkey.displayName })) });
      return 0;
    }
    if ((asked.op !== "create" && asked.op !== "get") || typeof asked.request !== "string") { answer({ error: "invalid" }); return 2; }
    // Windows cancelling the request (the person closed its window) ends the card in Vault too, whichever is up.
    let cancelled = false, drop: (() => Promise<unknown>) | undefined, stop!: (end: { state: "cancelled" }) => void; const stopped = new Promise<{ state: "cancelled" }>(done => { stop = done; });
    const giveUp = async () => { cancelled = true; stop({ state: "cancelled" }); await drop?.().catch(() => undefined); };
    void (async () => { for (;;) { const next = await lines.next(); if (next.done) return; if (String(next.value).trim() === "cancel") return await giveUp(); } })();
    const card = async (cancel: () => Promise<unknown>) => { drop = cancel; if (cancelled) await giveUp(); };
    const request = asked.request, send = () => asked.op === "create" ? api.passkeys.create({ request }) : api.passkeys.get({ request });
    let ticket: Awaited<ReturnType<typeof send>> | undefined;
    // As `vault ask`: each time Vault is found locked the person unlocks it and the request is sent again, three unlocks at most.
    for (let unlocks = 0; !ticket; unlocks++) {
      try { ticket = await send(); }
      catch (error) {
        if (!viaApp || (error as { code?: unknown })?.code !== "locked" || unlocks >= ASK_UNLOCKS) throw error;
        // The console's requests share one unlock card: one that another command waits on is not taken away.
        const shared = (await api.prompts.list(true)).some(prompt => prompt.kind === "unlock" && prompt.app.id === "vault-cli"), { id } = await api.prompts.unlock(copy("Use a passkey", "Usar una clave de acceso"));
        await card(async () => { if (!shared) await api.prompts.dismiss(id); });
        let state = "pending"; while (state === "pending") ({ state } = await Promise.race([stopped, api.prompts.wait(id)]));
        drop = undefined;
        if (cancelled || state !== "done") { answer({ state: cancelled ? "cancelled" : state }); return 0; }
      }
    }
    if ("excluded" in ticket) { answer({ state: "excluded" }); return 0; }
    const { id } = ticket; await card(() => api.passkeys.cancel(id));
    for (;;) {
      const waited = await api.passkeys.wait(id);
      if (waited.state === "pending") continue;
      if (waited.state !== "done" || !waited.result) { answer({ state: waited.state }); return 0; }
      answer({ state: "done", response: "attestation" in waited.result ? waited.result.attestation : waited.result.assertion }); return 0;
    }
  } catch (error) {
    answer({ error: (error as { code?: unknown })?.code ?? "failed" }); return 1;
  }
}
