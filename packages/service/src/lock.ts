import fs from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { ServiceError } from "./errors.ts";
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };
const PROBE_MS = 1000;
const validPort = (port: unknown): port is number => Number.isSafeInteger(port) && (port as number) >= 1 && (port as number) <= 65535;
/** Only a definite answer proves a lock stale: nothing listening, or a complete answer that `answers` rejects. A connection that was accepted but gives no complete answer by the total deadline is ambiguous, so it holds. */
const holds = (port: unknown, path: string, answers: (body: string) => boolean) => new Promise<boolean>(done => {
  if (!validPort(port)) return done(false);
  let connected = false, settled = false;
  const finish = (held: boolean) => { if (settled) return; settled = true; clearTimeout(timer); request.destroy(); done(held); };
  const request = http.get({ host: "127.0.0.1", port, path, agent: false });
  const timer = setTimeout(() => finish(connected), PROBE_MS);
  request.on("socket", socket => { if (socket.connecting) socket.once("connect", () => { connected = true; }); else connected = true; });
  request.on("error", () => finish(connected));
  request.on("response", response => {
    let body = ""; response.setEncoding("utf8");
    response.on("data", chunk => { if ((body += chunk).length > 256) finish(false); });
    response.on("end", () => { try { finish(answers(body)); } catch { finish(false); } });
    response.on("error", () => finish(true));
  });
});
/** The executable name of a live process, or undefined when it cannot be read. */
const image = (pid: number) => {
  try {
    if (process.platform === "win32") return /^"([^"]+)"/.exec(spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true, timeout: 5000 }).stdout)?.[1];
    // Node names its main thread, and Linux shows that name in place of the program's, so the program's file is read first.
    if (process.platform === "linux") try { return fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "").split("/").pop() || undefined; } catch { /* Not readable: ps may still tell. */ }
    return spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8", timeout: 5000 }).stdout.trim().split("/").pop()?.replace(/^(?:node-)?MainThread$/, "node") || undefined;
  } catch { return undefined; }
};
/** Whether the lock's owner still holds it. A live pid can be reused by an unrelated process, so it holds only when something answers for it. */
async function holder(home: string, owner: { pid: number; port?: unknown; token: string }) {
  if (!alive(owner.pid)) return false;
  if (owner.port !== undefined) return holds(owner.port, "/", body => JSON.parse(body).lock === owner.token);
  // A Vault 0.2.0 lock has no port; the service.json it wrote beside the lock names the same pid and the port to ask.
  let record: { pid?: unknown; port?: unknown } | undefined;
  try { const path = join(home, "run", "service.json"); if (fs.statSync(path).size <= 4096) record = JSON.parse(fs.readFileSync(path, "utf8")); } catch { record = undefined; }
  if (record?.pid === owner.pid && validPort(record.port)) return holds(record.port, "/v1/health", body => { const health = JSON.parse(body); return health.ok === true && health.pid === owner.pid; });
  // Nothing to ask: stale only when the pid is known to be some other kind of program.
  const name = image(owner.pid);
  return name === undefined || /^(node|vault|electron)(\.exe)?$/i.test(name);
}
export async function acquireLock(home: string): Promise<() => void> {
  const filename = join(home, "run", "service.lock"), token = randomUUID();
  // The probe answers only with the lease token, so a contender can tell this service from a process that merely inherited its pid.
  const probe = http.createServer((_request, response) => response.end(JSON.stringify({ lock: token }))); probe.unref();
  const close = () => { probe.close(); probe.closeAllConnections(); };
  try {
    await new Promise<void>((done, fail) => { probe.once("error", fail); probe.listen(0, "127.0.0.1", () => { probe.off("error", fail); done(); }); });
    const port = (probe.address() as { port: number }).port;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const fd = fs.openSync(filename, "wx", 0o600);
        try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, port, token })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        return () => {
          try { if (JSON.parse(fs.readFileSync(filename, "utf8")).token === token) fs.unlinkSync(filename); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
          finally { close(); }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        let owner;
        try { if (fs.statSync(filename).size > 1024) throw new Error(); owner = JSON.parse(fs.readFileSync(filename, "utf8")); } catch { throw new ServiceError("already_running", 409); }
        if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== "string" || !/^[a-f0-9-]{36}$/.test(owner.token)) throw new ServiceError("already_running", 409);
        if (await holder(home, owner)) throw new ServiceError("already_running", 409);
        // Only one contender may reap this stale lease; no contender can remove a new lease.
        const claim = join(home, "run", `reap-${owner.token}`); let claimed;
        try { claimed = fs.openSync(claim, "wx", 0o600); } catch { throw new ServiceError("already_running", 409); }
        const mine = fs.fstatSync(claimed, { bigint: true }).ino;
        try { if (JSON.parse(fs.readFileSync(filename, "utf8")).token === owner.token) fs.unlinkSync(filename); }
        finally { fs.closeSync(claimed); try { if (fs.statSync(claim, { bigint: true }).ino === mine) fs.unlinkSync(claim); } catch { /* already gone */ } }
      }
    }
    throw new ServiceError("already_running", 409);
  } catch (error) { close(); throw error; }
}
