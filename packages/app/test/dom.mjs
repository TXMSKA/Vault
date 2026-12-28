// Only the DOM operations used by the headless form. No Electron or browser.
class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.listeners = {};
    this.style = {setProperty(){}};
    this.dataset = {};
    this.value = "";
    this.disabled = false;
    this.selectionStart = this.selectionEnd = 0;
    this.classList = new Set();
    this.classList.contains = key => this.classList.has(key);
    this.classList.toggle = (key, on) => on ? this.classList.add(key) : this.classList.delete(key);
    this.classList.remove = key => this.classList.delete(key);
  }
  setAttribute(k,v) {
    this.attrs[k] = String(v);
    if(k==="data-id") this.dataset.id=v;
    if (k === "class") for (const x of v.split(" ")) this.classList.add(x);
    if (k === "value") this.value = String(v);
    if (k === "disabled") this.disabled = true;
  }
  hasAttribute(k) { return Object.hasOwn(this.attrs,k); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  append(...x) { for (const n of x) if(n instanceof Element) n.parentElement=this; this.children.push(...x); }
  after(...x) { const at=this.parentElement; if(!at) return; for(const n of x) if(n instanceof Element) { n.remove(); n.parentElement=at; } at.children.splice(at.children.indexOf(this)+1,0,...x); }
  replaceWith(x) { this.after(x); this.remove(); }
  contains(x) { return this===x || this.all().includes(x); }
  remove() { if(this.parentElement) this.parentElement.children=this.parentElement.children.filter(x=>x!==this); }
  closest(selector) { return this.classList.has(selector.slice(1)) ? this : this.parentElement?.closest(selector); }
  getBoundingClientRect() { return {left:0,top:0,bottom:100,height:100}; }
  prepend(...x) { this.children.unshift(...x); }
  replaceChildren(...x) { this.children=[]; this.append(...x); }
  addEventListener(k,fn) { (this.listeners[k] ??= []).push(fn); }
  async fire(k,props={}) {
    for (const fn of this.listeners[k] ?? []) await fn({target:this,preventDefault(){},...props});
  }
  all() { return this.children.flatMap(x=>x instanceof Element ? [x,...x.all()] : []); }
  querySelectorAll(selector) {
    if (selector.startsWith(".")) {
      const [classes,attr]=selector.replace("]","").split("[");
      return this.all().filter(x=>classes.slice(1).split(".").every(k=>x.classList.has(k)) && (!attr || attr==='data-id="'+x.dataset.id+'"'));
    }
    return this.all().filter(x=>selector.split(", ").includes(x.tag));
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  focus() { document.activeElement = this; }
  setSelectionRange(a,b) { this.selectionStart=a; this.selectionEnd=b; }
  async insert(text) {
    const left=this.value.slice(0,this.selectionStart), right=this.value.slice(this.selectionEnd);
    const part=this.maxLength ? text.slice(0,Math.max(0,this.maxLength-left.length-right.length)) : text;
    this.value=left+part+right;
    this.setSelectionRange(left.length+part.length,left.length+part.length);
    await this.fire("input");
  }
}
class Input extends Element {
  set value(v) { this.text = v.replace(/[\r\n]/g,""); }
  get value() { return this.text; }
}
class Area extends Element {}
globalThis.HTMLInputElement=Input;
globalThis.HTMLElement=Element;
globalThis.HTMLTextAreaElement=Area;
globalThis.document={
  body:new Element("body"),
  createElement: tag=>tag==="input" ? new Input(tag) : tag==="textarea" ? new Area(tag) : new Element(tag),
  createElementNS: (_,tag)=>new Element(tag),
  addEventListener(){}, removeEventListener(){}
};
globalThis.window={vault:{}};
