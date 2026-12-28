import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { executable } from "../../client/src/helper.ts";

/** `gone` ends when the program that asked has ended, closed its side or lost the helper. */
type Request = (path: string, app: string, packet: Buffer, gone: AbortSignal) => Promise<Buffer>;

/** Only the service's child can supply the Windows identity of a pipe client. */
export class SshPipe {
  busy = false;
  private child?: ChildProcess;
  private starting?: Promise<void>;
  private pipe: string;
  private request: Request;
  private home?: string;
  constructor(pipe: string, request: Request, home?: string) { this.pipe = pipe; this.request = request; this.home = home; }
  start(): Promise<void> {
    if (this.child) return this.starting!;
    if (process.platform !== "win32") return Promise.resolve();
    // `busy` is not cleared here: while another program holds the name, every retry must keep saying so until its own helper is serving or ends otherwise.
    this.starting = new Promise<void>(resolve => {
      let child;
      try { child = spawn(executable(this.home), ["ssh-agent", this.pipe], { shell: false, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }); }
      catch { resolve(); return; }
      this.child = child; const waiting = new Map<string, AbortController>();
      const timer = setTimeout(() => child.kill(), 60000);
      const finish = () => { clearTimeout(timer); resolve(); };
      child.once("error", finish);
      child.once("close", code => {
        for (const caller of waiting.values()) caller.abort();
        if (this.child === child) { this.child = undefined; this.busy = code === 32; }
        finish();
      });
      child.stdin.on("error", () => child.kill()); child.stdout.on("error", () => child.kill());
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on("line", async line => {
        if (this.child !== child) return;
        try {
          const { ready, id, gone, path, app, packet } = JSON.parse(line);
          if (ready === true) { this.busy = false; finish(); return; }
          if (gone === true) { waiting.get(id)?.abort(); return; }
          if (typeof id !== "string" || !/^\d+$/.test(id) || typeof path !== "string" || !path || typeof app !== "string" || !app || typeof packet !== "string" || packet.length > 350000) throw new Error();
          const data = Buffer.from(packet, "base64"), caller = new AbortController(); waiting.set(id, caller);
          let reply: Buffer;
          try { reply = await this.request(path, app, data, caller.signal); }
          catch { reply = Buffer.from([5]); }
          finally { data.fill(0); waiting.delete(id); }
          if (this.child === child) child.stdin.write(JSON.stringify({ id, packet: reply.toString("base64") }) + "\n");
        } catch { child.kill(); }
      });
    });
    return this.starting;
  }
  /** Whether the pipe is being served now: its helper runs. */
  get listening() { return !!this.child; }
  close() { this.child?.stdin?.end(); this.child = undefined; this.busy = false; }
}
