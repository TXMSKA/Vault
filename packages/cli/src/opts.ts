import { VaultClientError } from "../../client/src/index.ts";
/** Which flags a command takes: `values` take one word, `lists` take one word each time they are given, `switches` take none. */
export type FlagSpec = { values?: readonly string[]; lists?: readonly string[]; switches?: readonly string[] };
export type Parsed = { positional: string[]; value: Record<string, string>; list: Record<string, string[]>; on: Set<string> };
/** Reads the words after a command. A flag that is not listed, a flag given twice, or a flag without its word is refused as invalid (exit code 2). */
export function parseFlags(args: string[], spec: FlagSpec): Parsed {
  const result: Parsed = { positional: [], value: {}, list: {}, on: new Set() };
  for (let index = 0; index < args.length; index++) {
    const word = args[index];
    if (!word.startsWith("--") || word === "--") { result.positional.push(word); continue; }
    const equals = word.indexOf("="), flag = equals < 0 ? word : word.slice(0, equals);
    if (spec.switches?.includes(flag) && equals < 0) { if (result.on.has(flag)) throw new VaultClientError("invalid"); result.on.add(flag); continue; }
    const given = equals < 0 ? args[++index] : word.slice(equals + 1);
    if (given === undefined) throw new VaultClientError("invalid");
    if (spec.values?.includes(flag)) { if (flag in result.value) throw new VaultClientError("invalid"); result.value[flag] = given; }
    else if (spec.lists?.includes(flag)) (result.list[flag] ??= []).push(given);
    else throw new VaultClientError("invalid");
  }
  return result;
}
/** A whole number inside the limits, or invalid. */
export function whole(value: string, min: number, max: number): number {
  if (!/^[0-9]{1,6}$/.test(value)) throw new VaultClientError("invalid");
  const number = Number(value); if (number < min || number > max) throw new VaultClientError("invalid"); return number;
}
