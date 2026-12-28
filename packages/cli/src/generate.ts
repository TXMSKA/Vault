import { VaultClientError } from "../../client/src/index.ts";
import { copy } from "./copy.ts";
import { parseFlags, whole } from "./opts.ts";
// The password generator of the app (packages/app/src/renderer/generator.ts), with the same alphabets, bounds and defaults: 20 characters, with symbols, numbers and
// capitals. Lower case letters are always in, and a password has at least one character of every set in use. The random numbers are the system's.
export type GeneratorOptions = { length: number; symbols: boolean; numbers: boolean; uppercase: boolean };
export const LENGTH_MIN = 8, LENGTH_MAX = 64;
export const DEFAULT_GENERATOR: GeneratorOptions = { length: 20, symbols: true, numbers: true, uppercase: true };
const LOWER = "abcdefghijklmnopqrstuvwxyz", UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ", NUMBERS = "0123456789", SYMBOLS = "!@#$%^&*-_=+?";
function randomBelow(limit: number): number {
  const span = 2 ** 32, fair = span - span % limit, buffer = new Uint32Array(1);
  for (;;) { crypto.getRandomValues(buffer); if (buffer[0] < fair) return buffer[0] % limit; }
}
export function generate(options: GeneratorOptions, random: (limit: number) => number = randomBelow): string {
  const sets = [LOWER, ...options.uppercase ? [UPPER] : [], ...options.numbers ? [NUMBERS] : [], ...options.symbols ? [SYMBOLS] : []], all = sets.join("");
  const chosen = sets.map(set => set[random(set.length)]);
  while (chosen.length < options.length) chosen.push(all[random(all.length)]);
  for (let i = chosen.length - 1; i > 0; i--) { const j = random(i + 1); [chosen[i], chosen[j]] = [chosen[j], chosen[i]]; }
  return chosen.join("");
}
export const GENERATOR_FLAGS = { values: ["--length"], switches: ["--no-symbols", "--no-numbers", "--no-uppercase"] } as const;
/** The options the flags say, over the app's defaults. A length outside 8 to 64 is refused rather than moved. */
export function generatorOptions(parsed: ReturnType<typeof parseFlags>): GeneratorOptions {
  return { length: parsed.value["--length"] === undefined ? DEFAULT_GENERATOR.length : whole(parsed.value["--length"], LENGTH_MIN, LENGTH_MAX), symbols: !parsed.on.has("--no-symbols"), numbers: !parsed.on.has("--no-numbers"), uppercase: !parsed.on.has("--no-uppercase") };
}
export function generateCommand(args: string[], write: (text: string) => void) {
  const parsed = parseFlags(args, GENERATOR_FLAGS); if (parsed.positional.length) throw new VaultClientError("invalid");
  write(generate(generatorOptions(parsed)));
}
export const generateHelp = () => copy("vault generate [--length 8-64] [--no-symbols] [--no-numbers] [--no-uppercase]", "vault generate [--length 8-64] [--no-symbols] [--no-numbers] [--no-uppercase]: generar una contraseña (20 caracteres con símbolos, números y mayúsculas, salvo que se indique otra cosa)");
