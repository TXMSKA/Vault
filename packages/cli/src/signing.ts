import { VaultClientError } from "../../client/src/index.ts";
import { ASK_UNLOCKS } from "./ask.ts";
import type { Client, SigningPublic } from "../../client/src/types.ts";
import { copy } from "./copy.ts";
import type { CliIO } from "./main.ts";

/** The most bytes `vault sign` reads from standard input, the same limit the service holds. */
export const SIGN_MAX_BYTES = 64 * 1024;
/** The words the unlock prompt shows when `vault signing public` of an agent finds Vault locked. */
export const PUBLIC_UNLOCK_REASON = ["Read a public key", "Consultar una clave pública"] as const;
/** Codes the signing commands print on standard error, one per line, for the program that called them. */
export const SIGNING_CODES = ["denied", "expired", "exists", "not_found", "too_large", "locked", "invalid", "busy", "limited", "rate_limited", "pending", "revoked", "forbidden", "unavailable"] as const;
/** The exit code of each failure a caller stops on: declined, timed out, Vault locked or not running, no such key; anything else is 1, bad words 2. */
export const SIGNING_EXITS: Record<string, number> = { invalid: 2, denied: 3, expired: 4, locked: 5, unavailable: 5, not_found: 6 };

export type SigningCommand = { action: "create" | "public" | "sign"; name: string; label?: string; agent?: string; json?: boolean };

/** Reads `vault signing create|public <name> [--agent <id>]` and `vault sign <name> --label <text> [--agent <id>]`; undefined when the words are not one of them. */
export function signingCommand(args: string[], appId: RegExp): SigningCommand | undefined {
  const [command, ...rest] = args; let action: SigningCommand["action"], words: string[];
  if (command === "signing" && (rest[0] === "create" || rest[0] === "public")) { action = rest[0]; words = rest.slice(1); }
  else if (command === "sign") { action = "sign"; words = rest; }
  else return undefined;
  const [name, ...flags] = words; if (name === undefined || name.startsWith("--")) throw new VaultClientError("invalid");
  const result: SigningCommand = { action, name };
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index], value = flags[index + 1];
    if (flag === "--json" && action === "public" && !result.json) { result.json = true; index--; continue; }
    if (value === undefined) throw new VaultClientError("invalid");
    if (flag === "--agent" && result.agent === undefined && appId.test(value)) result.agent = value;
    else if (flag === "--label" && action === "sign" && result.label === undefined) result.label = value;
    else throw new VaultClientError("invalid");
  }
  if (action === "sign" && result.label === undefined) throw new VaultClientError("invalid");
  return result;
}

async function answer(api: Client, id: string) {
  for (;;) {
    const outcome = await api.signing.wait(id);
    if (outcome.state === "done") return outcome.result;
    if (outcome.state === "expired") throw new VaultClientError("expired");
    if (outcome.state !== "pending") throw new VaultClientError(outcome.error ?? "denied");
  }
}

/** `unlock` asks the person to unlock Vault for a public key read that finds it locked; creating and signing wait in their own prompt. */
export async function runSigning(api: Client, io: CliIO, command: SigningCommand, input: () => Promise<Buffer>, noWindow = false, unlock?: () => Promise<void>): Promise<number> {
  if (command.action === "public") {
    let key: SigningPublic | undefined;
    // As `vault ask`: each time Vault is found locked the person unlocks it and the key is read again, three unlocks at most.
    for (let unlocks = 0; !key; unlocks++) {
      try { key = await api.signing.public(command.name); }
      catch (error) { if (!unlock || !(error instanceof VaultClientError) || error.code !== "locked" || unlocks >= ASK_UNLOCKS) throw error; await unlock(); }
    }
    io.out(command.json ? `${JSON.stringify({ id: key.id, name: key.name, publicKey: key.publicKey, fingerprint: key.fingerprint })}\n` : `${key.publicKey}\n`); return 0;
  }
  if (command.action === "create") {
    const { id } = await api.signing.create(command.name);
    io.err(noWindow ? copy("Approve the new signing key on a paired phone (vault phones pair).\n", "Aprobar la clave de firma nueva en un teléfono vinculado (vault phones pair).\n") : copy("Approve the new signing key in Vault's window.\n", "Aprobar la clave de firma nueva en la ventana de Vault.\n"));
    const key = await answer(api, id) as SigningPublic;
    io.out(`${JSON.stringify({ id: key.id, name: key.name, publicKey: key.publicKey, fingerprint: key.fingerprint })}\n`); return 0;
  }
  const data = await input();
  try {
    if (!data.length) throw new VaultClientError("invalid");
    if (data.length > SIGN_MAX_BYTES) throw new VaultClientError("too_large");
    const { id } = await api.signing.sign(command.name, command.label!, data.toString("base64"));
    io.err(noWindow ? copy("Approve the signature on a paired phone (vault phones pair).\n", "Aprobar la firma en un teléfono vinculado (vault phones pair).\n") : copy("Approve the signature in Vault's window.\n", "Aprobar la firma en la ventana de Vault.\n"));
    io.out(`${await answer(api, id) as string}\n`); return 0;
  } finally { data.fill(0); }
}

/** Standard input whole, stopping one byte past the limit so a larger input is refused without being read to its end. */
export async function readInput(stream: NodeJS.ReadableStream & { isTTY?: boolean }): Promise<Buffer> {
  if (stream.isTTY) return Buffer.alloc(0);
  const parts: Buffer[] = []; let size = 0;
  for await (const chunk of stream) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    parts.push(part); size += part.length;
    if (size > SIGN_MAX_BYTES) break;
  }
  return Buffer.concat(parts);
}
