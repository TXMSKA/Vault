/**
 * The port to `vault browser-host`. It is opened when something is asked, says hello first, and closes after IDLE_MS with nothing to do, unless a card or a
 * notice is being held. Values pass through and are never kept, except the pictures of the rows seen, for as long as the port is open.
 */
export type State = "ready" | "locked" | "ask" | "denied" | "none" | "old" | "error";
export const HOST_NAME = "com.txmska.vault";
export const IDLE_MS = 20000;
/** How long an ordinary answer may take. Waiting for the person (connect, unlock) has no limit: the host ends it. */
const ANSWER_MS = 30000;
export class HostError extends Error {
  code: string; site?: string;
  constructor(code: string, site?: string) { super(code); this.code = code; this.site = site; }
}
type Port = { postMessage(message: unknown): void; disconnect(): void; onMessage: { addListener(run: (message: any) => void): void }; onDisconnect: { addListener(run: () => void): void } };
type Waiting = { resolve(answer: any): void; reject(error: HostError): void; timer?: ReturnType<typeof setTimeout>; parts: Record<string, string> };
export type HostOptions = { connect(name: string): Port; lastError(): string | undefined; browser(): Promise<string>; changed(state: State): void };

export function hostPort(options: HostOptions) {
  let port: Port | undefined, greeting: Promise<void> | undefined, next = 1, idle: ReturnType<typeof setTimeout> | undefined;
  let session = 0, state: State = "locked", language: "en" | "es" | undefined;
  const waiting = new Map<number, Waiting>(), holds = new Set<string>(), pictures = new Map<string, Promise<string | undefined>>();
  function set(value: State) {
    if (value === state) return;
    state = value;
    if (value !== "ready") { session++; pictures.clear(); }
    options.changed(value);
  }
  function rest() {
    clearTimeout(idle);
    if (port && !waiting.size && !holds.size) idle = setTimeout(close, IDLE_MS);
  }
  function drop(error: HostError) {
    clearTimeout(idle); port = undefined; greeting = undefined; pictures.clear();
    for (const request of waiting.values()) { clearTimeout(request.timer); request.reject(error); }
    waiting.clear();
  }
  function close() { const open = port; drop(new HostError("gone")); open?.disconnect(); }
  function send(op: string, fields: Record<string, unknown>, limit: number): Promise<any> {
    const open = port; if (!open) return Promise.reject(new HostError("gone"));
    const id = next++; clearTimeout(idle);
    return new Promise((resolve, reject) => {
      const request: Waiting = { resolve, reject, parts: {} }; waiting.set(id, request);
      if (limit) request.timer = setTimeout(() => { waiting.delete(id); reject(new HostError("unavailable")); rest(); }, limit);
      try { open.postMessage({ id, op, ...fields }); } catch { waiting.delete(id); clearTimeout(request.timer); reject(new HostError("gone")); rest(); }
    });
  }
  function receive(message: any) {
    if (message?.event === "state") { set(message.state); return; }
    const request = waiting.get(message?.id); if (!request) return;
    if (message.pictures) Object.assign(request.parts, message.pictures);
    if (message.more === true) return;
    waiting.delete(message.id); clearTimeout(request.timer);
    if (typeof message.error === "string") request.reject(new HostError(message.error, message.site));
    else request.resolve(message.pictures ? { ...message, pictures: request.parts } : message);
    rest();
  }
  async function greet() {
    const browser = await options.browser();
    const open = options.connect(HOST_NAME); port = open;
    let answered = false;
    open.onMessage.addListener(message => { if (port === open) receive(message); });
    open.onDisconnect.addListener(() => {
      const why = options.lastError() ?? "";
      if (port !== open) return;
      drop(new HostError(answered ? "gone" : /not found/i.test(why) ? "none" : "old"));
      if (answered) set("error");
    });
    const hello = await send("hello", { browser }, ANSWER_MS);
    answered = true; language = hello.language === "es" ? "es" : "en"; set(hello.state);
  }
  async function ready() {
    greeting ??= greet().catch((error: HostError) => {
      const why = error.code === "none" ? "none" : error.code === "old" || error.code === "invalid" ? "old" : "error";
      close(); set(why); throw new HostError(why);
    });
    await greeting;
  }
  return {
    get state() { return state; },
    get language() { return language; },
    get open() { return !!port; },
    async call(op: string, fields: Record<string, unknown> = {}, limit = ANSWER_MS): Promise<any> {
      await ready();
      const started = session, answer = await send(op, fields, limit);
      // An unlock cannot revive a read that was in flight when access ended.
      if (started !== session && ["fill", "code", "reveal", "logins", "check"].includes(op)) throw new HostError("stale");
      if (op === "lock") set("locked");
      return answer;
    },
    /** The state now. A port already open asks again, as the last one may be older than what the person just did. */
    async look(): Promise<State> {
      try {
        const greeted = !!greeting; await ready();
        if (greeted) { const answer = await send("hello", { browser: await options.browser() }, ANSWER_MS); language = answer.language === "es" ? "es" : "en"; set(answer.state); }
      } catch (error) { if (!port) return state; set("error"); }
      return state;
    },
    /** Asked once per port for each row, kept in memory only, never stored. */
    async pictures(ids: string[]): Promise<Record<string, string>> {
      await ready();
      // A list and the popup may ask for the same row before the first reply.
      const wanted = [...new Set(ids)].filter(id => !pictures.has(id));
      if (wanted.length) {
        const batch = send("pictures", { ids: wanted }, ANSWER_MS);
        for (const id of wanted) {
          const picture = batch.then(answer => answer.pictures?.[id] as string | undefined);
          pictures.set(id, picture);
          void picture.catch(() => { if (pictures.get(id) === picture) pictures.delete(id); });
        }
      }
      const result: Record<string, string> = {};
      await Promise.all(ids.map(async id => {
        const picture = pictures.get(id), data = await picture;
        if (data && pictures.get(id) === picture) result[id] = data;
      }));
      rest(); return result;
    },
    hold(key: string) { holds.add(key); clearTimeout(idle); },
    release(key: string) { holds.delete(key); rest(); },
    close,
  };
}
export type Host = ReturnType<typeof hostPort>;
