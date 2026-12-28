// Runs the stopped transitions of dual-ways.test.mjs for the rows and variants named, in a module instance of its own.
export async function part(tag, rows, variants) {
  const names = ["WAYS", "WAYS_ROW", "WAYS_VARIANT"], keep = Object.fromEntries(names.map(name => [name, process.env[name]]));
  Object.assign(process.env, { WAYS: "transitions-crash", WAYS_ROW: rows, WAYS_VARIANT: variants });
  try { await import(`./dual-ways.test.mjs?${tag}`); } finally { for (const name of names) if (keep[name] === undefined) delete process.env[name]; else process.env[name] = keep[name]; }
}
