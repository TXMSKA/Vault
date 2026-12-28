import { readCapped } from "vault-client";
import type { Client, EnvImportCount } from "vault-client";
import type { ImportChoice, ImportMapping, ImportPreview, ImportResult, ImportSide, ImportSource, Result } from "../shared/api.js";
import { codeOf } from "./link.ts";
export type ImportsOptions = { service(): Client | undefined };
/**
 * The file the person chose to import stays here; the window only ever holds its name. The service reads it, so the window never sees the file's text: what it asks
 * of the service carries titles and, for a conflict the person opens, the values they ask to see.
 */
export function createImports(options: ImportsOptions) {
  let chosen: string | undefined, open: string | undefined, generation = 0;
  async function run<T extends object>(work: (service: Client) => Promise<T>): Promise<Result<T>> {
    const service = options.service(); if (!service) return { ok: false, code: "unavailable" };
    try { return { ok: true, ...await work(service) } as Result<T>; } catch (error) { return { ok: false, code: codeOf(error), ...codeOf(error) === "vault_full" ? { fields: (error as { fields?: Record<string, string> }).fields } : {} }; }
  }
  return {
    choose(path: string, name: string): Result<{ name: string }> { chosen = path; return { ok: true, name }; },
    preview: (source: ImportSource, mapping: ImportMapping | null) => run(async service => {
      const path = chosen, ticket = generation;
      if (!path) throw { code: "no_file" };
      if (open) { const session = open; open = undefined; await service.importer.cancel(session).catch(() => undefined); }
      if (ticket !== generation) throw { code: "locked" };
      const preview = await service.importer.preview(path, source, mapping) as ImportPreview;
      if (ticket !== generation) throw { code: "locked" };
      open = preview.session || undefined; return { preview };
    }),
    /** A .env file into the environment entry named `project`, as `vault import f.env --from dotenv --project` does. The file is read here and never deleted. */
    env: (project: string) => run(async service => {
      const path = chosen, ticket = generation;
      if (!path) throw { code: "no_file" };
      const text = await readCapped(path);
      if (ticket !== generation) throw { code: "locked" };
      const counts: EnvImportCount = await service.importEnv(project, text); chosen = undefined; return { counts };
    }),
    detail: (session: string, index: number, reveal: boolean) => run(async service => ({ ...await service.importer.detail(session, index, reveal) as { existing: ImportSide; incoming: ImportSide } })),
    commit: (session: string, rest: ImportChoice, items: Record<string, ImportChoice>) => run(async service => {
      const result = await service.importer.commit(session, { rest, items }) as ImportResult; open = undefined; chosen = undefined; return { result };
    }),
    cancel: (session: string) => run(async service => { if (open === session) open = undefined; await service.importer.cancel(session); return {}; }),
    /** The vault is locked or the window is closing: the chosen file is forgotten. */
    forget() { generation++; chosen = undefined; open = undefined; },
  };
}
export type Imports = ReturnType<typeof createImports>;
