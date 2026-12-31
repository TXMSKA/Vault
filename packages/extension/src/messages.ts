/** Who sent a message to the worker and whether it may say it. A page is hostile: its address comes from the browser, never from the message. */
export type Field = "username" | "password" | "new" | "code";
export type Page = "popup" | "options" | "list" | "notice";
export type Who =
  | { kind: "content"; tabId: number; frameId: number; documentId: string; origin: string; url: string }
  | { kind: "page"; page: Page; tabId?: number; documentId?: string };
export type Sender = { id?: string; url?: string; origin?: string; frameId?: number; documentId?: string; tab?: { id?: number } };
export type Message = { type: string } & Record<string, any>;

export const FIELDS: readonly Field[] = ["username", "password", "new", "code"];
export const KEYS = ["ArrowUp", "ArrowDown", "Enter", "Escape"] as const;

const PAGES: Record<string, Page> = { "/popup.html": "popup", "/options.html": "options", "/list.html": "list", "/notice.html": "notice" };
export function who(sender: Sender | undefined, ownId: string): Who | undefined {
  if (!sender || sender.id !== ownId || typeof sender.url !== "string") return undefined;
  let url: URL; try { url = new URL(sender.url); } catch { return undefined; }
  const tabId = Number.isInteger(sender.tab?.id) && sender.tab!.id! >= 0 ? sender.tab!.id : undefined;
  if (url.protocol === "chrome-extension:") {
    const page = PAGES[url.pathname];
    return page ? { kind: "page", page, tabId, documentId: sender.documentId } : undefined;
  }
  // A content script: a tab, a frame and a document, and an origin the browser gives. A sandboxed or local frame has none worth matching.
  if (tabId === undefined || typeof sender.documentId !== "string" || !sender.documentId || !Number.isInteger(sender.frameId) || sender.frameId! < 0) return undefined;
  let origin: URL; try { origin = new URL(sender.origin ?? ""); } catch { return undefined; }
  if (origin.protocol !== "https:" && origin.protocol !== "http:") return undefined;
  return { kind: "content", tabId, frameId: sender.frameId!, documentId: sender.documentId, origin: origin.origin, url: url.origin === origin.origin ? url.href.slice(0, 8192) : `${origin.origin}/` };
}

type Check = (value: unknown) => boolean;
const text = (max: number, min = 0): Check => value => typeof value === "string" && value.length >= min && value.length <= max;
const one = (values: readonly string[]): Check => value => values.includes(value as string);
const flag: Check = value => typeof value === "boolean";
const whole: Check = value => Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 100000;
const uuid: Check = value => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
const ids: Check = value => Array.isArray(value) && value.length <= 40 && value.every(uuid);
const token = uuid;
const tab: Check = value => Number.isSafeInteger(value) && (value as number) >= 0;
const documentId = text(128, 1);

type Shape = [Record<string, Check>, Record<string, Check>?];
/** What a content script may say: which list to show, that a form was sent, that something closed, a key for the open list, and where it is when asked. */
const CONTENT: Record<string, Shape> = {
  focus: [{ field: one(FIELDS) }],
  key: [{ token, key: one(KEYS) }],
  submitted: [{ username: text(4096), password: text(16384) }],
  closed: [{}, { token }],
  here: [{}],
};
/** What each of the extension's own pages may ask. A page not named for a type cannot ask it. */
const PAGE: Record<string, [Page[], Record<string, Check>, Record<string, Check>?]> = {
  list: [["list"], { token }],
  size: [["list"], { token, height: whole, active: flag }],
  dismiss: [["list"], { token }],
  fill: [["list"], { token, entry: uuid }, { other: flag, code: flag }],
  use: [["list"], { token, password: text(64, 8) }],
  add: [["list"], { token }],
  alive: [["list", "notice", "popup"], {}, { token }],
  state: [["popup", "options"], {}],
  connect: [["list", "popup"], {}],
  unlock: [["list", "popup"], {}],
  lock: [["popup"], {}],
  open: [["list", "popup", "notice"], {}, { entry: uuid }],
  download: [["list", "popup"], {}],
  options: [["popup"], {}],
  pictures: [["list", "popup"], { ids }],
  code: [["list", "popup"], { entry: uuid }, { token, url: text(8192), other: flag }],
  site: [["popup"], { tab }],
  logins: [["popup"], {}, { url: text(8192) }],
  reveal: [["popup"], { entry: uuid, field: one(["username", "password", "website"]) }],
  copy: [["popup"], { entry: uuid, field: one(["username", "password", "code"]) }],
  "copy-made": [["popup"], { text: text(256, 1) }],
  visit: [["popup"], { url: text(8192, 1) }],
  complete: [["popup"], { tab, documentId, entry: uuid }, { other: flag }],
  suggest: [["popup"], { tab, documentId, password: text(64, 8) }],
  save: [["popup"], { title: text(500), username: text(4096), password: text(16384, 1), url: text(8192, 1) }],
  notice: [["notice"], { token }],
  "notice-size": [["notice"], { token, height: whole, width: whole }],
  "notice-reveal": [["notice"], { token }],
  "notice-save": [["notice"], { token }, { username: text(4096), edit: flag }],
  "notice-never": [["notice"], { token }],
  "notice-undo": [["notice"], { token }],
  "notice-close": [["notice"], { token }],
};
function fits(message: Message, needed: Record<string, Check>, may: Record<string, Check> = {}): boolean {
  const keys = Object.keys(message).filter(key => key !== "type");
  return Object.keys(needed).every(key => keys.includes(key)) && keys.every(key => Object.hasOwn(needed, key) ? needed[key](message[key]) : Object.hasOwn(may, key) && may[key](message[key]));
}
export function accept(from: Who, message: unknown): message is Message {
  if (!message || typeof message !== "object" || Array.isArray(message)) return false;
  const { type } = message as Message; if (typeof type !== "string") return false;
  if (from.kind === "content") return Object.hasOwn(CONTENT, type) && fits(message as Message, ...CONTENT[type]);
  if (!Object.hasOwn(PAGE, type)) return false;
  const [pages, needed, may] = PAGE[type];
  return pages.includes(from.page) && fits(message as Message, needed, may);
}
