// Minimal strict CBOR decoder: enough for a WebAuthn attestationObject and a COSE key.
// Supports uint, negint, byte string, text string, array, map (as Map), false/true/null/undefined.
// Rejects indefinite lengths, tags, floats, reserved info values, duplicate map keys and trailing bytes.
const MAX_DEPTH = 16;
export type Cbor = number | string | boolean | null | undefined | Buffer | Cbor[] | Map<number | string, Cbor>;
export function decodeFirst(input: Uint8Array, offset = 0): { value: Cbor; end: number } {
  const b = input; let pos = offset;
  const need = (n: number) => { if (n < 0 || pos + n > b.length) throw new Error("cbor: truncated"); };
  function readArg(ai: number): number {
    if (ai < 24) return ai;
    if (ai === 24) { need(1); return b[pos++]; }
    if (ai === 25) { need(2); const v = (b[pos] << 8) | b[pos + 1]; pos += 2; return v; }
    if (ai === 26) { need(4); const v = b[pos] * 2 ** 24 + (b[pos + 1] << 16) + (b[pos + 2] << 8) + b[pos + 3]; pos += 4; return v; }
    if (ai === 27) {
      need(8); let v = 0n;
      for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(b[pos + i]);
      pos += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("cbor: integer too large");
      return Number(v);
    }
    if (ai === 31) throw new Error("cbor: indefinite length not allowed");
    throw new Error("cbor: reserved additional info");
  }
  function item(depth: number): Cbor {
    if (depth > MAX_DEPTH) throw new Error("cbor: too deep");
    need(1); const ib = b[pos++], mt = ib >> 5, ai = ib & 31;
    if (mt === 7) {
      if (ai === 20) return false;
      if (ai === 21) return true;
      if (ai === 22) return null;
      if (ai === 23) return undefined;
      throw new Error("cbor: unsupported simple/float");
    }
    if (mt === 6) throw new Error("cbor: tags not supported");
    const arg = readArg(ai);
    switch (mt) {
      case 0: return arg;
      case 1: return -1 - arg;
      case 2: { need(arg); const out = Buffer.from(b.subarray(pos, pos + arg)); pos += arg; return out; }
      case 3: { need(arg); const s = new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(pos, pos + arg)); pos += arg; return s; }
      case 4: {
        if (arg > b.length - pos) throw new Error("cbor: truncated");
        const array: Cbor[] = []; for (let i = 0; i < arg; i++) array.push(item(depth + 1)); return array;
      }
      case 5: {
        if (arg > b.length - pos) throw new Error("cbor: truncated");
        const map = new Map<number | string, Cbor>();
        for (let i = 0; i < arg; i++) {
          const key = item(depth + 1);
          if (typeof key !== "number" && typeof key !== "string") throw new Error("cbor: bad map key");
          if (map.has(key)) throw new Error("cbor: duplicate map key");
          map.set(key, item(depth + 1));
        }
        return map;
      }
      default: throw new Error("cbor: unsupported");
    }
  }
  const value = item(0);
  return { value, end: pos };
}
export function decode(input: Uint8Array): Cbor {
  const { value, end } = decodeFirst(input, 0);
  if (end !== input.length) throw new Error("cbor: trailing bytes");
  return value;
}
