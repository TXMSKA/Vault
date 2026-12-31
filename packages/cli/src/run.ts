import { resolve } from "node:path";
import { readCapped, VaultClientError } from "../../client/src/index.ts";
import type { Approved, Client, Prompt, RunProgress, RunRequest, RunSummary } from "../../client/src/types.ts";
import { minutesTyped } from "./settings.ts";
import { copy, yes, no, windows } from "./copy.ts";
import { proofLabel, proven } from "./proof.ts";
import { foregroundWindow } from "./window.ts";
import type { CliIO } from "./main.ts";
export { AGENTS } from "../../client/src/agents.ts";
export type RunOptions = { project?: string; agent?: string; batch?: string; attach?: string; command?: string[] };
const pause = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const flags: Record<string, "project" | "agent" | "batch" | "attach"> = { "--project": "project", "--agent": "agent", "--batch": "batch", "--attach": "attach" };
/** Reads the flags before "--"; returns nothing when they do not form one of the run commands. */
export function runOptions(args: string[], appId: RegExp): RunOptions | undefined {
  const options: RunOptions = {};
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--") { options.command = args.slice(i + 1); break; }
    const key = flags[args[i]]; if (!key || options[key] !== undefined || args[i + 1] === undefined) return undefined;
    options[key] = args[++i];
  }
  const valid = options.attach !== undefined ? options.project === undefined && options.batch === undefined && options.command === undefined : !!options.project && !!options.command?.length !== (options.batch !== undefined);
  return valid && (options.agent === undefined || appId.test(options.agent)) ? options : undefined;
}
async function commands(options: RunOptions): Promise<string[][]> {
  if (options.command) return [options.command];
  let value: unknown;
  try { value = JSON.parse(await readCapped(resolve(options.batch!), 256 * 1024)); } catch { throw new VaultClientError("invalid"); }
  if (!Array.isArray(value) || !value.length || !value.every(argv => Array.isArray(argv) && argv.length && argv.every(arg => typeof arg === "string"))) throw new VaultClientError("invalid");
  return value as string[][];
}
// The request carries this terminal's folder and environment, so a command finds what it would find here.
function request(project: string, list: string[][]): RunRequest {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string" && /^[^=\0]{1,256}$/.test(entry[0]) && entry[1].length <= 32768 && !entry[1].includes("\0")));
  return { project, commands: list, cwd: process.cwd(), env };
}
/** Control, invisible and direction characters are shown as escapes, so a request cannot disguise what it runs. */
export const visible = (value: string) => value.replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu, char => { const code = char.codePointAt(0)!.toString(16); return char.length === 1 ? `\\u${code.padStart(4, "0")}` : `\\u{${code}}`; });
export const commandLine = (argv: string[]) => argv.map(arg => !arg || /[\s"'`$&|;<>()^%!*?]/.test(arg) ? `"${visible(arg).replace(/"/g, '\\"')}"` : visible(arg)).join(" ");
export function describe(io: CliIO, batch: RunSummary, now = Date.now()) {
  const count = batch.commands.length, minutes = Math.max(0, Math.ceil((Date.parse(batch.expiresAt) - now) / 60000)), name = visible(batch.app.name), project = visible(batch.project);
  io.write(copy(`${name} asks to run ${count === 1 ? "1 command" : `${count} commands`} with the values of "${project}".`, `${name} pide ejecutar ${count === 1 ? "1 comando" : `${count} comandos`} con las variables de "${project}".`));
  io.write(copy(`Folder: ${visible(batch.cwd)}`, `Carpeta: ${visible(batch.cwd)}`));
  for (const argv of batch.commands) io.write(`  ${commandLine(argv)}`);
  if (batch.problem) io.write(copy(`"${project}" ${batch.problem === "missing" ? "is not in Vault" : "names more than one entry in Vault"}, so approving fails.`, `"${project}" ${batch.problem === "missing" ? "no está en Vault" : "nombra más de una entrada de Vault"}, así que aprobar falla.`));
  else if (batch.short?.length) io.write(copy(`Shown as they are in the output, shorter than 4 characters: ${batch.short.join(", ")}.`, `Se ven tal cual en la salida, tienen menos de 4 caracteres: ${batch.short.join(", ")}.`));
  io.write(copy("The commands receive the values. Vault hides them in what the commands print, but a command, or a script it runs, can still save them somewhere else.", "Los comandos reciben las variables. Vault las oculta en lo que imprimen, pero un comando, o un script que ejecute, puede guardarlas en otro lado."));
  io.write(copy(`Request ${batch.id}, expires in ${minutes} min.`, `Pedido ${batch.id}, vence en ${minutes} min.`));
}
/** How long a new request waits, in words: the person chooses it, from one minute to 24 hours. */
export function waits(expiresAt: string, now = Date.now()): [string, string] {
  const minutes = Math.max(1, Math.round((Date.parse(expiresAt) - now) / 60000));
  if (minutes % 60) return [`${minutes} ${minutes === 1 ? "minute" : "minutes"}`, `${minutes} ${minutes === 1 ? "minuto" : "minutos"}`];
  const hours = minutes / 60;
  return [`${hours} ${hours === 1 ? "hour" : "hours"}`, `${hours} ${hours === 1 ? "hora" : "horas"}`];
}
/** Sends an answer with the pass an earlier proof of this process got, while it still stands: false when the person has to be asked. */
async function standing(api: Client, work: () => Promise<unknown>) {
  if (!api.confirmation.held()) return false;
  try { await work(); return true; }
  catch (error) { if (error instanceof VaultClientError && error.code === "proof_required") return false; throw error; }
}
async function prove(api: Client, io: CliIO, id: string): Promise<void> {
  if (await standing(api, () => api.runs.approveHeld(id))) return;
  const typed = await io.ask(proofLabel());
  try {
    if (typed) await api.runs.approve(id, typed); else await api.runs.approveWithHello(id, await foregroundWindow());
  } catch (error) {
    if (!(error instanceof VaultClientError)) throw error;
    if (error.code === "locked") throw new VaultClientError("not_verified");
    if (!typed && ["not_found", "unavailable"].includes(error.code)) throw new VaultClientError("hello_unavailable");
    throw error;
  }
}
function ended(io: CliIO, progress: RunProgress): number {
  if (progress.commands.some(command => command.truncated)) io.error(copy("Part of the output was left out: each command keeps at most 1 MB.", "Se omitió parte de la salida: cada comando guarda hasta 1 MB."));
  if (progress.status === "done") return 0;
  const failed = progress.commands.find(command => command.status === "failed"), notes: Record<string, [string, string]> = {
    rejected: ["The request was rejected. Nothing ran.", "Se rechazó el pedido. No se ejecutó nada."],
    expired: ["The request expired without an answer. Nothing ran.", "El pedido venció sin respuesta. No se ejecutó nada."],
    stopped: ["The run was stopped.", "Se detuvo la ejecución."],
    project: ["The project is not in Vault. Nothing ran.", "El proyecto no está en Vault. No se ejecutó nada."],
    conflict: ["More than one entry in Vault has this project's name. Nothing ran.", "Hay más de una entrada en Vault con el nombre de este proyecto. No se ejecutó nada."],
    not_found: ["The command was not found.", "No se encontró el comando."],
    unsafe_argument: ["A .cmd or .bat file cannot take \" % ! ^ & | < > in its arguments. Run the program itself instead.", "Un archivo .cmd o .bat no puede recibir \" % ! ^ & | < > en sus argumentos. El programa se puede ejecutar directamente."],
    timeout: ["A command ran for more than 15 minutes and was stopped.", "Un comando pasó los 15 minutos y se detuvo."],
    not_started: ["A command could not start.", "Un comando no pudo arrancar."],
  };
  const note = progress.status !== "failed" ? notes[progress.status] : progress.reason === "not_found" ? notes.project : progress.reason ? notes[progress.reason] : failed?.reason ? notes[failed.reason] : undefined;
  if (note) io.error(copy(...note));
  return failed?.exit || 1;
}
/** Prints a batch's masked output as it arrives and returns the exit code of the command that ended it. */
export async function follow(api: Client, io: CliIO, id: string, wait = pause): Promise<number> {
  let after = 0, misses = 0;
  for (;;) {
    let progress: RunProgress;
    try { progress = await api.runs.get(id, after); misses = 0; }
    catch (error) {
      // While a person confirms with Windows Hello the service answers nothing else for a while.
      if (error instanceof VaultClientError && ["busy", "unavailable", "rate_limited"].includes(error.code) && ++misses < 240) { await wait(500); continue; }
      throw error instanceof VaultClientError && error.code === "not_found" ? new VaultClientError("run_not_found") : error;
    }
    for (const chunk of progress.chunks) (chunk.stream === "stdout" ? io.out : io.err)(chunk.text);
    after = progress.next;
    if (progress.more) continue;
    if (progress.status !== "pending" && progress.status !== "running") return ended(io, progress);
    await wait(500);
  }
}
/**
 * An agent's run waits for the person, who approves it in their own terminal. A person's own run, typed in a terminal,
 * shows the same request and is approved in place with the master password or Windows Hello. When the Vault app is installed,
 * every run waits in the app's window instead, and the person's own run is no different from an agent's.
 */
export async function run(api: Client, io: CliIO, options: RunOptions, agent?: string, viaApp = false): Promise<number> {
  try {
    if (options.attach !== undefined) return await follow(api, io, options.attach);
    const list = await commands(options);
    if (agent !== undefined || viaApp) {
      const { id, expiresAt } = await api.runs.submit(request(options.project!, list)), [en, es] = waits(expiresAt);
      io.error(viaApp ? copy(`Waiting for approval in Vault's window. Request ${id}; it expires in ${en}.`, `Esperando aprobación en la ventana de Vault. Pedido ${id}; vence en ${es}.`) : !windows ? copy(`Waiting for approval: the person approves it by running "vault approve --terminal" in another terminal, or on a paired phone. Request ${id}; it expires in ${en}.`, `Esperando aprobación: la persona lo aprueba ejecutando "vault approve --terminal" en otra terminal, o desde un celular vinculado. Pedido ${id}; vence en ${es}.`) : copy(`Waiting for approval: the person approves it by running "vault approve" in their own terminal. Request ${id}; it expires in ${en}.`, `Esperando aprobación: la persona lo aprueba ejecutando "vault approve" en su propia terminal. Pedido ${id}; vence en ${es}.`));
      return await follow(api, io, id);
    }
    // A run waits by itself while Vault is locked: the one proof given over it opens Vault and approves it.
    const { id } = await api.runs.submit(request(options.project!, list)), batch = (await api.runs.list()).find(item => item.id === id);
    if (batch) describe(io, batch);
    await prove(api, io, id);
    return await follow(api, io, id);
  } catch (error) {
    if (agent !== undefined && error instanceof VaultClientError && error.code === "pending") {
      io.error(copy(`Vault has not allowed this agent yet. The person allows it once with: vault apps allow ${agent}`, `Vault todavía no autorizó a este agente. La persona lo autoriza una vez con: vault apps allow ${agent}`)); return 1;
    }
    throw error;
  }
}
type Asked = Extract<Prompt, { kind: "key" | "permission" | "app" }>;
const access = { agent: ["It may ask for commands and keys; each request is approved apart.", "Puede pedir comandos y claves; cada pedido se aprueba aparte."], browser: ["It may fill and save website passwords.", "Puede completar y guardar claves de sitios web."], app: ["It may read and save every entry.", "Puede leer y guardar todas las entradas."] } as const;
/** What a key, permission or new-app request says, in the person's terminal: who asks and for what. Never a secret value. */
function describeAsked(io: CliIO, prompt: Asked, now = Date.now()) {
  const minutes = Math.max(0, Math.ceil((Date.parse(prompt.expiresAt) - now) / 60000)), name = visible(prompt.app.name);
  if (prompt.kind === "key") io.write(copy(`${name} asks to read the key "${visible(prompt.summary.label)}".`, `${name} pide leer la clave "${visible(prompt.summary.label)}".`));
  else if (prompt.kind === "app") { io.write(copy(`${name} (${visible(prompt.app.id)}) asks to use Vault.`, `${name} (${visible(prompt.app.id)}) pide usar Vault.`)); const [en, es] = access[prompt.summary.reads]; io.write(copy(en, es)); }
  else io.write(copy(`${name} asks for permission to import entries into Vault.`, `${name} pide permiso para importar entradas en Vault.`));
  io.write(copy(`Request ${prompt.id}, expires in ${minutes} min.`, `Pedido ${prompt.id}, vence en ${minutes} min.`));
}
/** The proof of a key or permission request, asked as for a run: the master password typed here, or Windows Hello over this window. */
async function proveAsked(api: Client, io: CliIO, prompt: Asked): Promise<void> {
  if (prompt.kind === "app") { await proven(io, proof => api.apps.allow(prompt.app.id, proof, prompt.id)); return; }
  if (await standing(api, () => prompt.kind === "key" ? api.keys.approveHeld(prompt.id) : api.permissions.importHeld(prompt.app.id, prompt.id))) return;
  const typed = await io.ask(proofLabel());
  try {
    if (prompt.kind === "key") { if (typed) await api.keys.approve(prompt.id, typed); else await api.keys.approveWithHello(prompt.id, await foregroundWindow()); }
    else if (typed) await api.permissions.importWithPassword(typed, prompt.app.id, prompt.id); else await api.permissions.importWithHello(await foregroundWindow(), prompt.app.id, prompt.id);
  } catch (error) {
    if (!(error instanceof VaultClientError)) throw error;
    if (error.code === "locked") throw new VaultClientError("not_verified");
    if (!typed && ["not_found", "unavailable"].includes(error.code)) throw new VaultClientError("hello_unavailable");
    throw error;
  }
}
/**
 * "Allow" at the console: the choices beyond once, each with the master password typed here (Windows Hello is not taken for these). Returns what was
 * chosen, or nothing when the person left it.
 */
async function ahead(api: Client, io: CliIO, send: (password: string, allow: string) => Promise<Approved>): Promise<string | undefined> {
  const minutes = (await api.settings.get()).allowMinutes;
  const length = minutes % 60 ? copy(`${minutes} minutes`, `${minutes} minutos`) : minutes === 60 ? copy("1 hour", "1 hora") : copy(`${minutes / 60} hours`, `${minutes / 60} horas`);
  io.write(copy(`  1 Always this request\n  2 Everything for ${length}\n  3 Everything until restart\n  4 Everything, custom`, `  1 Siempre este pedido\n  2 Todo por ${length}\n  3 Todo hasta reiniciar\n  4 Todo, personalizado`));
  const picked = (await io.ask(copy("Allow (1-4, Enter leaves it waiting): ", "Permitir (1-4, Enter lo deja esperando): "))).trim();
  let allow = ({ "1": "always", "2": `all:${minutes}`, "3": "all:restart" } as Record<string, string>)[picked];
  if (picked === "4") {
    const typed = minutesTyped((await io.ask(copy("Minutes (1 to 1440, or like 3h): ", "Minutos (1 a 1440, o como 3h): "))).trim());
    if (typeof typed !== "number" || !(typed >= 1 && typed <= 1440)) throw new VaultClientError("invalid");
    allow = `all:${typed}`;
  }
  if (!allow) return undefined;
  if (allow.startsWith("all:")) io.write(copy("Any request will be approved without asking.", "Cualquier pedido se aprobará sin preguntar."));
  const password = await io.ask(copy("Master password: ", "Contraseña maestra: "));
  if (!password) return undefined;
  try {
    if ((await send(password, allow)).kept === false) io.write(copy("Approved. The rule could not be saved: the next one asks again.", "Aprobado. No se pudo guardar la regla: el próximo vuelve a preguntar."));
  } catch (error) { if (error instanceof VaultClientError && error.code === "locked") throw new VaultClientError("not_verified"); throw error; }
  return allow;
}
/**
 * Lists the waiting requests in the person's terminal and approves or rejects each one: runs, requests to read a key and requests for the import permission. "a" approves this
 * request and every one after it, and `--all` approves every waiting request without the menu: both ask for the master password once and send the whole list to Vault with that one
 * proof. New apps are answered individually. Signing, SSH, passkeys, picking a key and typing a value
 * for an agent stay in the Vault app, which shows what they act on.
 */
export async function approve(api: Client, io: CliIO, everything = false): Promise<number> {
  // Waiting requests hold what they ask for while Vault is locked too, so the list comes first and the one proof over it opens Vault.
  // This process keeps the confirmation its own proof gives it, for the time the person chose; only a person at a terminal gets one.
  if (io.isTTY()) api.confirmation.keep();
  const waiting = (await api.runs.list()).filter(batch => batch.status === "pending");
  const asked = (await api.prompts.list(true)).filter((prompt): prompt is Asked => prompt.kind === "key" || prompt.kind === "permission" || prompt.kind === "app");
  if (!waiting.length && !asked.length) { io.write(copy("No requests are waiting.", "No hay pedidos esperando.")); return 0; }
  const question = () => io.ask(copy("Approve? (y/n, a approves this and the rest, p allows ahead of time, Enter leaves it waiting): ", "¿Aprobar? (s/n, t aprueba este y los demás, p permite por adelantado, Enter lo deja esperando): "));
  const every = (answer: string) => ["a", "all", "t", "todo", "todos", "todas"].includes(answer.trim().toLowerCase());
  type Item = { id: string; show(): void; done(): string; name: string; one(): Promise<void>; reject(): Promise<unknown>; allow?(password: string, choice: string): Promise<Approved> };
  const items: Item[] = [
    ...waiting.map((batch): Item => ({ id: batch.id, show: () => describe(io, batch), name: visible(batch.app.name), done: () => copy("Approved. The commands are running; their output goes to whoever asked.", "Aprobado. Los comandos se están ejecutando; la salida le llega a quien lo pidió."), one: () => prove(api, io, batch.id), reject: () => api.runs.reject(batch.id), allow: (password, choice) => api.runs.approve(batch.id, password, choice) })),
    ...asked.map((prompt): Item => ({ id: prompt.id, show: () => describeAsked(io, prompt), name: visible(prompt.app.name),
      done: () => prompt.kind === "key" ? copy(`${visible(prompt.app.name)} can now read the key "${visible(prompt.summary.label)}".`, `${visible(prompt.app.name)} ya puede leer la clave "${visible(prompt.summary.label)}".`) : prompt.kind === "app" ? copy(`${visible(prompt.app.name)} can now use Vault.`, `${visible(prompt.app.name)} ya puede usar Vault.`) : copy(`${visible(prompt.app.name)} can now import entries into Vault.`, `${visible(prompt.app.name)} ya puede importar entradas en Vault.`),
      one: () => proveAsked(api, io, prompt), reject: () => api.prompts.dismiss(prompt.id),
      // A new app is allowed on its own: never ahead of time, never with the rest.
      allow: prompt.kind === "app" ? undefined : async (password, choice) => {
        if (prompt.kind === "key") return api.keys.approve(prompt.id, password, choice);
        const { kept } = await api.permissions.importWithPassword(password, prompt.app.id, prompt.id, choice);
        return { ok: true, kept };
      } })),
  ];
  // One proof for the rest: the whole list goes to Vault in one call, and each request answers on its own.
  let failed = 0;
  const together = async (all: Item[], ask: boolean) => {
    const rest = all.filter(item => item.allow);
    for (const item of all) if (!item.allow) io.write(copy(`${item.name} was left waiting: a new app is allowed on its own, with vault approve.`, `${item.name} quedó esperando: una app nueva se permite por separado, con vault approve.`));
    if (!rest.length) return;
    // One yes for what was just printed: only the requests in this list are sent.
    if (ask && !yes(await io.ask(copy(`Approve the ${rest.length === 1 ? "request" : `${rest.length} requests`} shown above? (y/n): `, `¿Aprobar ${rest.length === 1 ? "el pedido mostrado" : `los ${rest.length} pedidos mostrados`}? (s/n): `)))) throw new VaultClientError("cancelled");
    let results: Awaited<ReturnType<Client["prompts"]["approveAll"]>>["results"] = [];
    const send = async (proof?: { password: string }) => { ({ results } = await api.prompts.approveAll(rest.map(item => item.id), proof)); };
    if (!await standing(api, () => send())) {
      try { await send({ password: await io.ask(copy("Master password: ", "Contraseña maestra: ")) }); }
      catch (error) { if (error instanceof VaultClientError && error.code === "locked") throw new VaultClientError("not_verified"); throw error; }
    }
    for (const [index, result] of results.entries()) {
      if (result.ok) io.write(rest[index].done());
      else { failed++; io.write(copy(`Could not approve the request from ${rest[index].name}: ${result.code}.`, `No se pudo aprobar el pedido de ${rest[index].name}: ${result.code}.`)); }
    }
  };
  if (everything) {
    for (const item of items) { item.show(); io.write(""); }
    await together(items, false); return failed ? 1 : 0;
  }
  for (const [index, item] of items.entries()) {
    item.show();
    const answer = item.allow ? await question() : await io.ask(copy("Allow this app? (y/n, Enter leaves it waiting): ", "¿Permitir esta app? (s/n, Enter la deja esperando): "));
    if (every(answer)) { for (const rest of items.slice(index + 1)) { rest.show(); io.write(""); } await together(items.slice(index), true); return failed ? 1 : 0; }
    // Ahead of time is for a person at a terminal only.
    if (answer.trim().toLowerCase() === "p" && io.isTTY() && item.allow) {
      const chosen = await ahead(api, io, item.allow);
      if (!chosen) { io.write(copy("Left waiting.", "Quedó esperando.")); continue; }
      io.write(item.done());
      // With everything allowed, what still waits is approved by Vault itself.
      if (chosen.startsWith("all:")) break;
    } else if (yes(answer)) { await item.one(); io.write(item.done()); }
    else if (no(answer)) { await item.reject(); io.write(copy(`Request from ${item.name} rejected.`, `Se rechazó el pedido de ${item.name}.`)); }
    else io.write(copy("Left waiting.", "Quedó esperando."));
  }
  return failed ? 1 : 0;
}
