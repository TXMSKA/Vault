/**
 * Which saved website belongs to the page that is open. Paths, queries and hashes are never compared: a login of a site shows on every page of it.
 * "same" and "under" fill in one press; "related" is offered after a warning; anything else is another site.
 */
export type SiteMatch = "same" | "under" | "related" | "other";
// Endings under which anyone can register a site of their own, so two hosts below one of them are strangers.
const SHARED = new Set(["co.uk", "com.ar", "com.br", "com.mx", "com.au", "co.jp", "github.io", "gitlab.io", "vercel.app", "netlify.app", "pages.dev", "workers.dev", "web.app", "firebaseapp.com", "herokuapp.com", "azurewebsites.net", "blogspot.com", "cloudfront.net", "amazonaws.com"]);
const SECOND = new Set(["com", "co", "net", "org", "gov", "gob", "edu", "ac", "or", "ne", "go"]);
// On these a page without https never leaves the device.
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

type Site = { secure: boolean; local: boolean; host: string; port: string };
function site(value: string): Site | undefined {
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== "https:" && url.protocol !== "http:" || url.username || url.password) return undefined;
  // Only literal loopback hosts qualify for HTTP, before folding www for login matching.
  return { secure: url.protocol === "https:", local: LOCAL.has(url.hostname), host: url.hostname.replace(/^www\./, ""), port: url.port };
}
/** The part of a host that names its owner; nothing for an address, a single word or a shared ending. */
function base(host: string): string | undefined {
  if (host.startsWith("[") || /^\d+(?:\.\d+){3}$/.test(host) || SHARED.has(host)) return undefined;
  const labels = host.split("."); if (labels.length < 2 || labels.some(label => !label)) return undefined;
  const last = labels.slice(-2), count = SHARED.has(last.join(".")) || last[1].length === 2 && SECOND.has(last[0]) ? 3 : 2;
  return labels.length < count ? undefined : labels.slice(-count).join(".");
}
export function siteMatch(saved: string, page: string): SiteMatch {
  const typed = saved.trim(), from = typed ? site(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`) : undefined, to = site(page);
  if (!from || !to || from.secure && !to.secure && !to.local) return "other";
  if (from.host === to.host) return from.port === to.port ? "same" : "related";
  const owner = base(from.host);
  if (!owner) return "other";
  if (from.port === to.port && to.host.endsWith(`.${from.host}`)) return "under";
  return base(to.host) === owner ? "related" : "other";
}
