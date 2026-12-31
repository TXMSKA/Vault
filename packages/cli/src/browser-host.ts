import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIPBOARD_MS, newEntry, siteMatch, totp } from "vault-core";
import type { Entry } from "vault-core";
import { connect, findService, installedApp, resolveHome, VaultClientError } from "../../client/src/index.ts";
import { BROWSERS } from "../../client/src/agents.ts";
import { serviceEnv } from "../../client/src/paths.ts";
import type { Client, EntryRow, LoginSummary } from "../../client/src/types.ts";
import { BROWSER_IDS, originOf } from "./browser-ids.ts";
import { markHost, removeDeadMarks } from "./host-marks.ts";
import { chosenLanguage } from "./settings.ts";
import { copy, spanish, useLanguage } from "./copy.ts";
import { installedVersion } from "./update.ts";

// What a Linux desktop needs to show a window, which the service's environment leaves out.
const DESKTOP = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "DBUS_SESSION_BUS_ADDRESS"];
/** Starts the installed app, or hands the words to the one that is open, with the service's environment and never the browser's. */
function startApp(app: string, args: string[], home: string): void {
  const env = serviceEnv(home); delete env.ELECTRON_RUN_AS_NODE;
  if (process.platform === "linux") for (const name of DESKTOP) if (process.env[name] !== undefined) env[name] = process.env[name];
  const child = spawn(app, args, { cwd: dirname(app), env, shell: false, detached: true, windowsHide: false, stdio: "ignore" }); child.on("error", () => {}); child.unref();
}
/**
 * `vault browser-host`: what the browser starts for the Vault extension, over native messaging (a 4 byte little endian length and UTF-8 JSON, both ways).
 * It is an app of its own, `browser-<name>`, that holds no key, writes nothing but its mark and logs nothing. An error is a fixed code, never a value.
 */
export type HostOptions = {
  home: string; input: NodeJS.ReadableStream; output(frame: Buffer): void;
  /** For tests: the extension ids, the command that holds a copied value, how the app is started, and the clock. */
  ids?: readonly string[]; clip?: string[]; launch?(app: string, args: string[]): void; now?(): number;
};
const MESSAGE_CAP = 1024 * 1024, PART_CAP = 700 * 1000, RUNNING = 8, QUEUED = 64, UNDO_MS = 2 * 60 * 1000, POLL_MS = 2000;
type State = "ready" | "locked" | "ask" | "denied" | "none";
type Answer = Record<string, unknown>;
class Refused extends Error {
  code: string; extra: Answer;
  constructor(code: string, extra: Answer = {}) { super(code); this.code = code; this.extra = extra; }
}
const codeOf = (error: unknown) => error instanceof VaultClientError || error instanceof Refused ? error.code : "failed";

type Check = (value: unknown) => boolean;
const string = (max: number, min = 0): Check => value => typeof value === "string" && value.length >= min && value.length <= max;
const uuid: Check = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const oneOf = (...values: string[]): Check => value => values.includes(value as string);
const url = string(8192), username = string(4096), password = string(16384, 1);
/** What each op takes: the keys it needs, then the ones it may carry. Anything else is `invalid`. */
const OPS: Record<string, [Record<string, Check>, Record<string, Check>?]> = {
  hello: [{ browser: value => typeof value === "string" && Object.hasOwn(BROWSERS, `browser-${value}`) }],
  connect: [{}], unlock: [{}], lock: [{}],
  logins: [{}, { url }],
  pictures: [{ ids: value => Array.isArray(value) && value.length <= 40 && value.every(uuid) }],
  fill: [{ entry: uuid, url }, { other: value => typeof value === "boolean" }],
  code: [{ entry: uuid, url }, { other: value => typeof value === "boolean" }],
  reveal: [{ entry: uuid, field: oneOf("username", "password", "website") }],
  copy: [{ entry: uuid, field: oneOf("username", "password", "code") }],
  // A password the extension just made: on the clipboard it is treated as a saved one.
  "copy-made": [{ text: string(256, 1) }],
  check: [{ url, username, password }],
  save: [{ title: string(500), username, password, url }],
  update: [{ entry: uuid, version: value => Number.isSafeInteger(value) && (value as number) > 0, password }, { username }],
  undo: [{ undo: uuid }],
  open: [{}, { entry: uuid }],
};
function valid(request: Answer): boolean {
  const spec = typeof request.op === "string" && Object.hasOwn(OPS, request.op) ? OPS[request.op] : undefined; if (!spec) return false;
  const [needed, may = {}] = spec, keys = Object.keys(request).filter(key => key !== "id" && key !== "op");
  return Object.keys(needed).every(key => keys.includes(key) && needed[key](request[key])) && keys.every(key => Object.hasOwn(needed, key) || Object.hasOwn(may, key) && may[key](request[key]));
}
const value = (row: EntryRow, id: string) => row.entry.fields.find(field => field.id === id)?.value ?? "";
/** The host of a saved website, for the warning before filling it elsewhere. */
function savedHost(website: string): string {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(website) ? website : `https://${website}`).host; } catch { return ""; }
}
const byTitle = (a: LoginSummary, b: LoginSummary) => a.title.localeCompare(b.title);
const RANK = { same: 0, under: 1, related: 2 } as const;
/** The page a login is saved from: only its origin, as the rest of an address may carry what nobody should keep, and no part of it is compared. */
function pageOf(address: string): URL {
  let page: URL; try { page = new URL(address); } catch { throw new Refused("invalid"); }
  if (page.protocol !== "https:" && page.protocol !== "http:" || page.username || page.password) throw new Refused("invalid");
  return page;
}

export async function browserHost(args: string[], options: HostOptions): Promise<number> {
  // The browser passes the caller's origin first; what follows (its window, on Windows) is not read.
  if (!(options.ids ?? BROWSER_IDS).some(id => args[0] === originOf(id))) return 2;
  const { home, input } = options, now = options.now ?? Date.now;
  const installed = () => existsSync(join(home, "install.json")), created = () => existsSync(join(home, "store", "envelope.json"));
  let mark: ReturnType<typeof markHost> | undefined;
  try { if (installed()) { mark = markHost(home); removeDeadMarks(home); } } catch { return 1; }

  let finish!: () => void; const ended = new Promise<void>(done => { finish = done; });
  let closing = false, stopped = false;
  /** A wait for the person ends when the port does: its answer could not be delivered. */
  let abandon!: () => void; const abandoned = new Promise<never>((_, fail) => { abandon = () => fail(new Refused("cancelled")); }); abandoned.catch(() => undefined);

  const send = (answer: Answer) => {
    if (stopped) return;
    let body = Buffer.from(JSON.stringify(answer));
    if (body.length > MESSAGE_CAP) body = Buffer.from(JSON.stringify({ id: answer.id ?? null, error: "too_large" }));
    const head = Buffer.alloc(4); head.writeUInt32LE(body.length); options.output(Buffer.concat([head, body]));
  };

  let browser: string | undefined, client: Promise<Client> | undefined, allowed = false, last: State | undefined, poll: NodeJS.Timeout | undefined, polling = false;
  const api = (): Promise<Client> => {
    if (!browser) throw new Refused("invalid");
    if (!installed()) throw new Refused("none");
    return client ??= connect({ home, app: { id: browser, name: BROWSERS[browser], kind: "app" }, waitForAccess: false }).catch(error => { client = undefined; throw error; });
  };
  /** The connection of a browser the person allowed. Looking at the status raises no card, so no op but `connect` ever asks for permission. */
  const granted = async (): Promise<Client> => {
    const found = await api();
    if (!allowed) { await found.status(); await found.present(); allowed = true; }
    return found;
  };
  async function state(): Promise<State> {
    if (!installed() || !created()) return "none";
    try {
      const status = await (await api()).status();
      return !status.created ? "none" : status.unlocked ? "ready" : "locked";
    } catch (error) {
      const code = codeOf(error);
      if (code === "pending") return "ask"; if (code === "revoked") return "denied"; if (code === "none" || code === "not_installed") return "none";
      throw error;
    }
  }
  /** Tells the extension when the state changes. It reads the status only, which counts as nobody's activity, and never starts a service that stopped. */
  async function watch() {
    if (polling || closing) return; polling = true;
    try {
      const next = created() && !await findService(home) ? "locked" : await state();
      if (next !== last && !closing) { last = next; send({ event: "state", state: next }); }
    } catch { /* The next turn asks again. */ } finally { polling = false; }
  }
  async function answered(found: Client, prompt: string): Promise<"done" | "cancelled" | "expired"> {
    for (;;) { const { state } = await Promise.race([found.prompts.wait(prompt), abandoned]); if (state !== "pending") return state; }
  }
  const login = async (entry: unknown) => (await granted()).getLogin(entry as string);
  /** The saved login for a page: the host compares the addresses itself, whatever the extension says. */
  async function siteLogin(request: Answer): Promise<EntryRow> {
    const row = await login(request.entry), website = value(row, "website"), match = siteMatch(website, request.url as string);
    if (match !== "same" && match !== "under" && request.other !== true) throw new Refused("other_site", { site: savedHost(website) });
    return row;
  }
  async function currentCode(row: EntryRow) {
    if (!row.entry.totp) throw new Refused("not_found");
    const time = now();
    try { return { code: await totp(row.entry.totp, time), left: 30 - Math.floor(time / 1000) % 30 }; } catch { throw new Refused("not_found"); }
  }

  /** What puts a save back, by the token its answer gave. The earlier password lives only here, for two minutes. */
  const undos = new Map<string, { run(): Promise<unknown>; timer: NodeJS.Timeout; busy?: boolean; expires: number }>();
  function undoable(run: () => Promise<unknown>): string {
    const token = randomUUID(), timer = setTimeout(() => { undos.delete(token); }, UNDO_MS); timer.unref();
    undos.set(token, { run, timer, expires: now() + UNDO_MS }); return token;
  }
  const changed = (entry: Entry, values: Record<string, string>): Entry => {
    const fields = entry.fields.map(field => Object.hasOwn(values, field.id) ? { ...field, value: values[field.id] } : field);
    for (const [id, text] of Object.entries(values)) if (!fields.some(field => field.id === id)) fields.push({ id, name: "", value: text, secret: id === "password" });
    return { ...entry, fields };
  };

  /** One process holds a copied value on after this one is gone; it answers one byte once the copy is made. */
  function hold(text: string): Promise<void> {
    const command = options.clip ?? [process.execPath, fileURLToPath(new URL(`./main${extname(import.meta.url)}`, import.meta.url)), "browser-clip"];
    return new Promise((done, fail) => {
      // The whole environment: a Linux desktop's clipboard is found through it. The value is never part of it.
      const child = spawn(command[0], command.slice(1), { detached: true, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, VAULT_HOME: home } });
      let over = false;
      const end = (copied: boolean) => {
        if (over) return; over = true; clearTimeout(timer); child.stdin?.destroy(); child.stdout?.destroy(); child.unref();
        if (copied) done(); else fail(new Refused("clipboard"));
      };
      // The first run of a new helper waits on the antivirus.
      const timer = setTimeout(() => end(false), 70000);
      child.once("error", () => end(false)); child.stdin!.on("error", () => {});
      child.stdout!.once("data", (part: Buffer) => end(part[0] === 49)); child.stdout!.once("end", () => end(false));
      child.stdin!.end(text);
    });
  }

  async function handle(request: Answer): Promise<Answer> {
    switch (request.op) {
      case "hello": {
        const name = `browser-${request.browser as string}`;
        if (browser && browser !== name) throw new Refused("invalid");
        browser = name;
        try { removeDeadMarks(home); } catch { /* Only tidying. */ }
        useLanguage(chosenLanguage(home));
        const found = await state(); last = found;
        poll ??= setInterval(() => { void watch(); }, POLL_MS);
        return { state: found, language: spanish() ? "es" : "en", version: await installedVersion() };
      }
      case "connect": {
        if (!created()) throw new Refused("none");
        try {
          const found = await api();
          // The first real call of an app never allowed raises its card.
          try { await found.listLogins(); }
          catch (error) {
            const prompt = error instanceof VaultClientError && error.code === "pending" ? error.prompt : undefined;
            if (prompt) { const end = await answered(found, prompt); if (end !== "done") throw new Refused(end === "expired" ? "expired" : "denied"); }
            else if (codeOf(error) !== "locked") throw error;
          }
          await granted();
        } catch (error) { if (codeOf(error) === "revoked") throw new Refused("denied"); throw error; }
        return {};
      }
      case "unlock": {
        const found = await granted(); await found.present();
        useLanguage(chosenLanguage(home));
        const { id } = await found.prompts.unlock(copy(`Fill in ${BROWSERS[browser!]}`, `Completar en ${BROWSERS[browser!]}`));
        const end = await answered(found, id); if (end !== "done") throw new Refused(end);
        return {};
      }
      case "lock": await (await api()).lock(); return {};
      case "logins": {
        const all = (await (await granted()).listLogins()).sort(byTitle), here = [];
        if (request.url !== undefined) for (const row of all) { const match = siteMatch(row.website, request.url as string); if (match !== "other") here.push({ ...row, match }); }
        return { here: here.sort((a, b) => RANK[a.match] - RANK[b.match] || byTitle(a, b)), all };
      }
      case "pictures": {
        const found = await granted(); let part: Record<string, string> = {}, size = 0;
        for (const entry of new Set(request.ids as string[])) {
          let icon: string | undefined;
          try { icon = (await found.getLogin(entry)).entry.icon; } catch (error) { if (codeOf(error) !== "not_found") throw error; }
          if (!icon?.startsWith("image:")) continue;
          if (size && size + icon.length > PART_CAP) { send({ id: request.id, ok: true, pictures: part, more: true }); part = {}; size = 0; }
          part[entry] = icon; size += icon.length + entry.length + 8;
        }
        return { pictures: part, more: false };
      }
      case "fill": { const row = await siteLogin(request); return { username: value(row, "username"), password: value(row, "password") }; }
      case "code": return currentCode(await siteLogin(request));
      case "reveal": return { value: value(await login(request.entry), request.field as string) };
      case "copy": {
        const row = await login(request.entry), text = request.field === "code" ? (await currentCode(row)).code : value(row, request.field as string);
        if (!text) throw new Refused("not_found");
        await hold(text); return { copied: true, ms: CLIPBOARD_MS };
      }
      case "copy-made": {
        // A generated value has no login read to check the current permission and lock.
        if (!(await (await granted()).status()).unlocked) throw new Refused("locked");
        await hold(request.text as string); return { copied: true, ms: CLIPBOARD_MS };
      }
      case "check": {
        const address = pageOf(request.url as string).href, found = await granted();
        const near = (await found.listLogins()).filter(row => row.username === request.username)
          .map(row => ({ ...row, match: siteMatch(row.website, address) })).filter(row => row.match === "same" || row.match === "under")
          .sort((a, b) => RANK[a.match as "same"] - RANK[b.match as "same"] || byTitle(a, b));
        for (const row of near) if (value(await found.getLogin(row.id), "password") === request.password) return { check: "same" };
        return { check: near.length ? { changed: { entry: near[0].id, version: near[0].version, title: near[0].title } } : "new" };
      }
      case "save": {
        const page = pageOf(request.url as string), found = await granted();
        const entry = changed(newEntry("login"), { username: request.username as string, password: request.password as string, website: page.origin });
        entry.title = (request.title as string).trim() || page.hostname.replace(/^www\./, "");
        const { version } = await found.entries.save(entry, 0);
        return { entry: entry.id, version, undo: undoable(() => found.entries.remove(entry.id, version)) };
      }
      case "update": {
        const found = await granted(), row = await found.getLogin(request.entry as string);
        if (row.version !== request.version) throw new Refused("conflict");
        const earlier = { username: value(row, "username"), password: value(row, "password") };
        const { version } = await found.entries.save(changed(row.entry, { password: request.password as string, ...request.username === undefined ? {} : { username: request.username as string } }), row.version);
        return { entry: row.entry.id, version, undo: undoable(async () => {
          const current = await found.getLogin(row.entry.id); if (current.version !== version) throw new Refused("conflict");
          await found.entries.save(changed(current.entry, earlier), version);
        }) };
      }
      case "undo": {
        const token = request.undo as string, held = undos.get(token); if (!held || held.busy || now() >= held.expires) throw new Refused("not_found");
        // A refusal may be retried, but must never put back a token that expired during the request.
        held.busy = true;
        try { await held.run(); } finally { held.busy = false; }
        clearTimeout(held.timer); undos.delete(token); return {};
      }
      case "open": {
        const app = installedApp(home); if (!app) throw new Refused("unavailable");
        const extra = request.entry === undefined ? [] : [`--entry=${request.entry as string}`];
        (options.launch ?? ((program, words) => startApp(program, words, home)))(app, extra);
        return {};
      }
      default: throw new Refused("invalid");
    }
  }

  // Requests run side by side, at most RUNNING; the rest wait their turn.
  const queue: Answer[] = []; let running = 0, drained: (() => void) | undefined;
  function next() {
    while (running < RUNNING && queue.length) {
      const request = queue.shift()!; running++;
      void handle(request).then(result => send({ id: request.id, ok: true, ...result }), error => send({ id: request.id, error: codeOf(error), ...error instanceof Refused ? error.extra : {} }))
        .finally(() => { running--; next(); if (!running && !queue.length) drained?.(); });
    }
  }
  function receive(body: Buffer) {
    let request: unknown; try { request = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)); } catch { request = undefined; }
    const object = !!request && typeof request === "object" && !Array.isArray(request), id = object && Number.isSafeInteger((request as Answer).id) ? (request as Answer).id : null;
    if (id === null || !valid(request as Answer)) { send({ id, error: "invalid" }); return; }
    if (queue.length >= QUEUED) { send({ id, error: "busy" }); return; }
    queue.push(request as Answer); next();
  }
  // A message over the cap is answered and its bytes are passed over, so the ones after it are still read.
  let held: Buffer = Buffer.alloc(0), skip = 0;
  const read = (chunk: Buffer) => {
    let data = Buffer.concat([held, chunk]);
    for (;;) {
      if (skip) { const passed = Math.min(skip, data.length); skip -= passed; data = data.subarray(passed); if (skip) break; }
      if (data.length < 4) break;
      const length = data.readUInt32LE(0);
      if (length > MESSAGE_CAP) { send({ id: null, error: "too_large" }); skip = length; data = data.subarray(4); continue; }
      if (data.length < 4 + length) break;
      receive(data.subarray(4, 4 + length)); data = data.subarray(4 + length);
    }
    held = Buffer.from(data);
  };
  const close = () => {
    if (closing) return; closing = true; abandon();
    const done = new Promise<void>(resolve => { drained = resolve; if (!running && !queue.length) resolve(); });
    void done.then(finish);
  };
  // `vault uninstall` takes the mark away and waits for this process to go, whatever is in flight.
  const marked = setInterval(() => { if (mark?.gone()) { stopped = true; closing = true; abandon(); finish(); } }, 250);
  input.on("data", read); input.once("end", close); input.once("close", close); input.once("error", close);
  await ended;
  clearInterval(marked); clearInterval(poll); input.off("data", read); input.pause();
  for (const held of undos.values()) clearTimeout(held.timer); undos.clear();
  // Leaving is said only to a service that runs: saying it must not start one. Asked to go by an uninstall, it goes at once.
  try { if (!stopped && client && await findService(home)) await (await client).close(); } catch { /* The service forgets the presence on its own. */ }
  mark?.remove();
  return 0;
}

/** The command: standard output carries frames and nothing else, and every other print goes nowhere. */
export async function runBrowserHost(args: string[]): Promise<number> {
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write = (() => true) as typeof process.stdout.write;
  process.stdout.on("error", () => {});
  process.on("uncaughtException", () => process.exit(1));
  const code = await browserHost(args, { home: resolveHome(), input: process.stdin, output: frame => { write(frame); } });
  // A wait given up may still hold its connection open; this ends the process once the last frame is out.
  if (code !== 2) setTimeout(() => process.exit(code), 200).unref();
  return code;
}
