import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { privateDirectory } from "../../client/src/private.ts";

// Each process the browser starts (the host, and the one that holds a copied value) keeps <home>/run/hosts/<pid> while it lives. Taking the mark away asks it to leave.
const folder = (home: string) => join(home, "run", "hosts");
// Linux keeps a process that ended in its list until its parent asks for it (state Z), which a parent that is busy, or a container without an init, may never do.
const ended = (pid: number) => { try { return process.platform === "linux" && /\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { return false; } };
export const alive = (pid: number) => { try { process.kill(pid, 0); return !ended(pid); } catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; } };

const marks = (home: string): number[] => { try { return readdirSync(folder(home)).filter(name => /^[1-9]\d*$/.test(name)).map(Number); } catch { return []; } };
const drop = (home: string, pid: number) => { try { rmSync(join(folder(home), String(pid)), { force: true }); } catch { /* Another process may be taking it away too. */ } };
/** Marks this process. `gone` says whether someone asked it to leave; `remove` is for its own end. */
export function markHost(home: string): { gone(): boolean; remove(): void } {
  privateDirectory(folder(home), home);
  const mark = join(folder(home), String(process.pid)); writeFileSync(mark, "", { mode: 0o600 });
  return { gone: () => !existsSync(mark), remove: () => drop(home, process.pid) };
}
export function removeDeadMarks(home: string): void { for (const pid of marks(home)) if (!alive(pid)) drop(home, pid); }
/** Takes every mark away and answers the processes that were still running. */
export function removeMarks(home: string): number[] {
  const found = marks(home); for (const pid of found) drop(home, pid);
  return found.filter(alive);
}
