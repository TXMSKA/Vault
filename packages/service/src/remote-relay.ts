// The calls to the relay, which only holds messages. Phone approval (remote.ts) makes them while the vault is open and unlocking from a phone (remote-unlock.ts) while it is locked.
import { accessHashOf } from "./protocol/envelope.js";
import { ServiceError } from "./errors.ts";

/** A relay slot as the relay knows it: its id and access token. */
export type RelaySlot = { pairId: string; token: string };
/** `response` caps one relay answer, `message` one body in UTF-8 bytes, `recv` the bodies taken from one answer. */
export type RelayLimits = { response: number; message: number; recv: number };
type Options = { url: string; fetch: typeof fetch; limits: RelayLimits; /** Whether a call that is not `keep` may go out now. */ allowed: () => boolean; debug: (event: string, fields?: Record<string, unknown>) => void };

/** A relay answer read up to `cap` bytes; a longer one is refused whole. */
async function boundedJson(response: Response, cap: number): Promise<unknown> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) { await response.body?.cancel().catch(() => undefined); throw new Error("too_large"); }
  if (!response.body) return null;
  const reader = response.body.getReader(), parts: Uint8Array[] = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    size += value.byteLength; if (size > cap) { await reader.cancel().catch(() => undefined); throw new Error("too_large"); }
    parts.push(value);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8")); } catch { return null; }
}

export class RelayLink {
  private options: Options; private abort = new AbortController();
  constructor(options: Options) { this.options = options; }
  get signal() { return this.abort.signal; }
  /** Aborts the calls in flight; `keep` calls go on. */
  cut() { this.abort.abort(); this.abort = new AbortController(); }
  /** One relay call. Only `keep` calls go out when the link is not allowed; anything else is refused, and `cut` aborts it in flight. */
  async call(op: string, { method = "POST", body, query = "", token, keep = false }: { method?: string; body?: unknown; query?: string; token?: string; keep?: boolean } = {}) {
    if (!keep && !this.options.allowed()) throw new ServiceError("locked", 423);
    const headers: Record<string, string> = { "content-type": "application/json" }; if (token) headers["X-Relay-Token"] = token;
    const signal = keep ? AbortSignal.timeout(10000) : AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)]);
    const response = await this.options.fetch(`${this.options.url}?op=${op}${query}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
    type Reply = { messages?: { body: unknown }[]; error?: { code?: string } };
    const json = await boundedJson(response, this.options.limits.response) as Reply | null;
    return { status: response.status, ok: response.ok, json };
  }
  async open(slot: RelaySlot) { return this.call("open", { body: { pairId: slot.pairId, accessHash: await accessHashOf(slot.token) } }); }
  close(slot: RelaySlot) { return this.call("close", { token: slot.token, body: { pairId: slot.pairId }, keep: true }).catch(() => undefined); }
  /** Sends one body; throws when the relay does not take it, marked `gone` when the slot no longer exists. */
  async send(slot: RelaySlot, to: "phone" | "vault", body: unknown, keep = false) {
    const result = await this.call("send", { token: slot.token, keep, body: { pairId: slot.pairId, to, body } });
    if (result.status === 401) throw Object.assign(new Error("gone"), { gone: true });
    if (!result.ok) throw new Error("relay");
  }
  /** The bodies waiting for Vault; one over the relay's own limit is dropped. */
  async receive(slot: RelaySlot): Promise<unknown[]> {
    const result = await this.call("recv", { method: "GET", token: slot.token, query: `&pairId=${encodeURIComponent(slot.pairId)}&to=vault` });
    if (result.status === 401) throw Object.assign(new Error("gone"), { gone: true });
    if (!result.ok || !Array.isArray(result.json?.messages)) throw new Error("relay");
    const { recv, message } = this.options.limits;
    // The relay's limit is in UTF-8 bytes, so that is what is measured here.
    return result.json.messages.slice(0, recv).map(row => row?.body).filter(body => {
      if (body === undefined) return false;
      if (Buffer.byteLength(JSON.stringify(body), "utf8") <= message) return true;
      this.options.debug("remote_drop", { reason: "size" }); return false;
    });
  }
}
