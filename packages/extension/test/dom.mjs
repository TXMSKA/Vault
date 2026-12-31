// Just enough of a document for the content script's field finding: the saved forms are parsed, and nothing is drawn. A box is 200 by 32 unless its style or
// data-width says otherwise; display:none, visibility:hidden and opacity:0 on it or around it hide it.
const VOID = new Set(["input", "br", "img", "hr", "meta", "link"]);

function matchesOne(element, selector) {
  const found = /^([a-z0-9-]+|\*)?((?:\[[^\]]+\])*)$/i.exec(selector.trim());
  if (!found) throw new Error(`The fake document has no selector ${selector}.`);
  const [, tag, filters] = found;
  if (tag && tag !== "*" && element.localName !== tag) return false;
  return [...filters.matchAll(/\[([a-z0-9-]+)(?:=([^\]]+))?\]/gi)].every(([, name, value]) => element.hasAttribute(name) && (value === undefined || element.getAttribute(name) === value.replace(/^["']|["']$/g, "")));
}

class Node {
  constructor() { this.childNodes = []; this.parentNode = null; }
  get children() { return this.childNodes.filter(node => node instanceof Element); }
  get textContent() { return this.childNodes.map(node => typeof node === "string" ? node : node.textContent).join(""); }
  querySelectorAll(selector) {
    const all = [], walk = node => { for (const child of node.children) { if (selector.split(",").some(part => matchesOne(child, part))) all.push(child); walk(child); } };
    walk(this); return all;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
export class Root extends Node {
  getElementById(id) { return this.querySelectorAll("*").find(element => element.getAttribute("id") === id) ?? null; }
}
class Element extends Node {
  constructor(tag, attributes) { super(); this.localName = tag; this.attributes = attributes; this.shadowRoot = null; }
  getAttribute(name) { return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null; }
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  getAttributeNames() { return Object.keys(this.attributes); }
  get parentElement() { return this.parentNode instanceof Element ? this.parentNode : null; }
  get isConnected() { return true; }
  getRootNode() { let node = this; while (node.parentNode) node = node.parentNode; return node; }
  closest(selector) { for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node; return null; }
  matches(selector) {
    if (selector === ":disabled") return this.hasAttribute("disabled") || !!this.closest("fieldset[disabled]");
    if (selector === "dialog:modal") return false;
    return selector.split(",").some(part => matchesOne(this, part));
  }
  style(pattern) { for (let node = this; node; node = node.parentElement ?? node.parentNode?.host) if (pattern.test(node.getAttribute("style") ?? "")) return true; return false; }
  getBoundingClientRect() {
    const none = this.style(/display:\s*none/), away = this.style(/(left|top):\s*-\d{3,}px/);
    const width = none ? 0 : Number(this.getAttribute("data-width") ?? 200), height = none ? 0 : 32, left = away ? -9999 : 10, top = 10;
    return { width, height, left, top, right: left + width, bottom: top + height };
  }
  checkVisibility() { return !this.style(/display:\s*none|visibility:\s*hidden|opacity:\s*0(?![.\d])/); }
}
class Input extends Element {
  get type() { const type = (this.getAttribute("type") ?? "text").toLowerCase(); return ["text", "email", "password", "tel", "number", "search", "checkbox", "radio", "hidden", "submit", "button"].includes(type) ? type : "text"; }
  get disabled() { return this.hasAttribute("disabled"); }
  get readOnly() { return this.hasAttribute("readonly"); }
  get maxLength() { return Number(this.getAttribute("maxlength") ?? -1); }
  get inputMode() { return this.getAttribute("inputmode") ?? ""; }
  get value() { return this.getAttribute("value") ?? ""; }
  get form() { return this.closest("form"); }
  get labels() {
    const id = this.getAttribute("id"), root = this.getRootNode();
    const named = id ? root.querySelectorAll("label").filter(label => label.getAttribute("for") === id) : [];
    const around = this.closest("label");
    return around && !named.includes(around) ? [...named, around] : named;
  }
}

export function parse(html) {
  const document = new Root(), stack = [document];
  for (const [, comment, close, open, attributes, self, text] of html.matchAll(/(<!--[\s\S]*?-->|<![^>]*>)|<\/([a-z0-9-]+)\s*>|<([a-z0-9-]+)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*(\/?)>|([^<]+)/gi)) {
    const top = stack[stack.length - 1];
    if (comment) continue;
    if (text) { top.childNodes.push(text); continue; }
    if (close) { const at = stack.findLastIndex(node => node.localName === close.toLowerCase() || node.template === close.toLowerCase()); if (at > 0) stack.length = at; continue; }
    const tag = open.toLowerCase(), values = {};
    for (const [, name, a, b, c] of attributes.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) values[name.toLowerCase()] = a ?? b ?? c ?? "";
    if (tag === "template" && values.shadowrootmode === "open") {
      const shadow = new Root(); shadow.host = top; shadow.template = "template"; top.shadowRoot = shadow; stack.push(shadow); continue;
    }
    const element = tag === "input" ? new Input(tag, values) : new Element(tag, values);
    element.parentNode = top; top.childNodes.push(element);
    if (!VOID.has(tag) && !self) stack.push(element);
  }
  document.body = document.querySelector("body") ?? document;
  return document;
}
