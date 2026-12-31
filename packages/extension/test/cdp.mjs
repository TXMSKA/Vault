// A headless browser with a throwaway profile, spoken to over its own protocol: no dependency. VAULT_BROWSER names the browser.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = ms => new Promise(done => setTimeout(done, ms));
export async function until(test, ms = 10000, what = "something") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { try { const found = await test(); if (found) return found; } catch { /* not yet */ } }
  throw new Error(`timeout waiting for ${what}`);
}

export async function launch({ args = [], profile = mkdtempSync(join(tmpdir(), "extension-browser-")), env = process.env } = {}) {
  const program = process.env.VAULT_BROWSER;
  if (!program || !existsSync(program)) throw new Error("VAULT_BROWSER must name a Chrome, Chromium or Edge program.");
  const child = spawn(program, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-sync", ...args, "about:blank"], { stdio: "ignore", windowsHide: true, env });
  const port = await until(() => readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n"), 20000, "the browser");
  const socket = new WebSocket(`ws://127.0.0.1:${port[0]}${port[1]}`);
  await new Promise((done, failed) => { socket.addEventListener("open", done, { once: true }); socket.addEventListener("error", failed, { once: true }); });
  let next = 1;
  const pending = new Map(), listeners = new Set();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data), found = pending.get(message.id);
    if (found) { pending.delete(message.id); if (message.error) found.failed(new Error(`${found.method}: ${message.error.message}`)); else found.done(message.result); }
    else for (const listener of listeners) listener(message);
  });
  const send = (method, params = {}, sessionId) => new Promise((done, failed) => { const id = next++; pending.set(id, { done, failed, method }); socket.send(JSON.stringify({ id, method, params, ...sessionId ? { sessionId } : {} })); });

  /** One target: a tab, or a service worker or frame attached to. */
  async function attach(targetId) {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const call = (method, params) => send(method, params, sessionId);
    const evaluate = async (expression, contextId) => {
      const answer = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, ...contextId ? { contextId } : {} });
      if (answer.exceptionDetails) throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text);
      return answer.result.value;
    };
    /** A press the page takes as the person's: the pointer over the middle of the element. */
    const click = async selector => {
      const at = await until(() => evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return;const r=e.getBoundingClientRect();return r.width&&[r.x+r.width/2,r.y+r.height/2]})()`), 5000, selector);
      await clickAt(at[0], at[1]);
    };
    const clickAt = async (x, y) => { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await call("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 }); };
    const key = async (name, code, keyCode, text) => { for (const type of ["keyDown", "keyUp"]) await call("Input.dispatchKeyEvent", { type, key: name, code, windowsVirtualKeyCode: keyCode, ...type === "keyDown" && text ? { text } : {} }); };
    return { targetId, sessionId, call, evaluate, click, clickAt, key, type: text => call("Input.insertText", { text }), goto: async url => { await call("Page.enable"); await call("Page.navigate", { url }); await until(() => evaluate(`location.href !== 'about:blank' && document.readyState === 'complete'`), 15000, url); } };
  }
  const page = async () => attach((await send("Target.createTarget", { url: "about:blank" })).targetId);
  async function close() {
    try { await send("Browser.close"); } catch { /* gone already */ }
    await until(() => child.exitCode !== null, 8000, "the browser to leave").catch(() => child.kill());
    socket.close();
    for (let i = 0; i < 20; i++) { try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(200); } }
  }
  return { send, attach, page, close, listeners, profile, targets: async () => (await send("Target.getTargets")).targetInfos };
}
