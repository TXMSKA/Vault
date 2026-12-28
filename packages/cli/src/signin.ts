import { Agent, get } from "node:http";
import { createInterface } from "node:readline";
import { copy, windows } from "./copy.ts";
import type { CliIO } from "./main.ts";

// A Cosmic sign-in ends with the browser opening a one-time address on 127.0.0.1, where the service waits. A browser on another computer cannot reach
// it, so while the command waits the person may paste here the address that browser ended at, and the command requests it on this computer.

/** A line from the terminal, which shows what is pasted; nothing once `signal` ends the wait or the input closes. The line is kept nowhere. */
export function readPastedLine(signal: AbortSignal): Promise<string | undefined> {
  return new Promise(done => {
    if (signal.aborted) return done(undefined);
    const reader = createInterface({ input: process.stdin, terminal: false });
    const finish = (line?: string) => { signal.removeEventListener("abort", stop); done(line); reader.close(); process.stdin.pause(); };
    const stop = () => finish();
    reader.once("line", finish); reader.once("close", () => done(undefined)); signal.addEventListener("abort", stop, { once: true });
  });
}
/** The pasted address, only when it is this sign-in's own callback: the address, port and path the sign-in named, with a query, and nothing else. */
export function pastedCallback(line: string, signIn: string): string | undefined {
  const text = line.trim();
  try {
    const expected = new URL(signIn).searchParams.get("redirectUri") ?? "";
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/callback$/.test(expected) || !text.startsWith(`${expected}?`) || !/^[\x21-\x7e]{1,2048}$/.test(text) || text.includes("#")) return undefined;
    return new URL(text).href;
  } catch { return undefined; }
}
/** Requests the pasted address straight from this computer, whatever proxy the environment names, and answers whether the sign-in took it: it refuses a wrong or incomplete one with an empty answer and keeps waiting. */
function deliver(target: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((done, fail) => {
    const request = get(target, { agent: new Agent(), signal: AbortSignal.any([signal, AbortSignal.timeout(130000)]) }, response => {
      let empty = true;
      response.on("data", () => { empty = false; }); response.on("error", fail); response.on("end", () => done(response.statusCode === 200 || !empty));
    });
    request.on("error", fail);
  });
}
/** Waits for the sign-in. Off Windows, in a terminal, it also takes the address a browser elsewhere ended at. */
export async function waitForSignIn<T>(io: CliIO, signIn: string, wait: () => Promise<T>, pasting = !windows): Promise<T> {
  const ended = new AbortController(), line = io.line?.bind(io);
  if (pasting && line && io.isTTY()) {
    io.write(copy("With the browser on another computer: sign in there, copy the address it ends at (it starts with http://127.0.0.1 and that page does not load) and paste it here, then press Enter.", "Con el navegador en otra computadora: iniciar sesión ahí, copiar la dirección en la que termina (empieza con http://127.0.0.1 y esa página no carga), pegarla aquí y presionar Enter."));
    void (async () => {
      while (!ended.signal.aborted) {
        const pasted = await line(ended.signal);
        if (pasted === undefined) return;
        if (!pasted.trim()) continue;
        const target = pastedCallback(pasted, signIn);
        if (!target) { io.write(copy("That is not the address of this sign-in. Nothing was sent.", "Esa no es la dirección de este inicio de sesión. No se envió nada.")); continue; }
        try {
          if (await deliver(target, ended.signal)) return;
          if (!ended.signal.aborted) io.write(copy("The sign-in did not accept that address. Copy it again, whole, and paste it.", "El inicio de sesión no aceptó esa dirección. Copiarla otra vez, completa, y pegarla."));
        } catch { if (!ended.signal.aborted) io.write(copy("The address could not be delivered. It can be pasted again.", "No se pudo entregar la dirección. Se puede volver a pegar.")); }
      }
    })().catch(() => {});
  }
  try { return await wait(); } finally { ended.abort(); }
}
