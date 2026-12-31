import "../../../test/guard.mjs";
import "./dom.mjs";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KINDS } from "vault-core";
import { Vault } from "../../service/src/vault.ts";
import { sshKey } from "../../service/src/ssh-key.ts";
import { createEntries } from "../src/main/entries.ts";
import { createSshHosts } from "../src/main/ssh-hosts.ts";
import { createLink } from "../src/main/link.ts";
import { accepts } from "../src/main/validate.ts";
import { entryPane } from "../src/renderer/entry.ts";
import { visible } from "../src/renderer/filter.ts";
import { formPane } from "../src/renderer/form.ts";
import { en, es } from "../src/renderer/i18n.ts";
import { ADD_ORDER } from "../src/renderer/kinds.ts";
import { reviewList } from "../src/renderer/review.ts";
import { glyphOf, request } from "../src/renderer/requests.ts";
import { bridge, view } from "../src/renderer/ui.ts";

export const counts = { checks: 0 };
const check = value => { counts.checks++; assert.ok(value); };
const home = await mkdtemp(join(tmpdir(), "app-ssh-")), vault = new Vault(join(home, "store"), Date.now, 600000, () => {});
const manager = { id: "vault-app", name: "Vault", kind: "cosmic", status: "granted", kinds: [...KINDS], permissions: [] };
const service = {
  sshKey: async ({ privateKey, passphrase }) => sshKey(privateKey, passphrase),
  entries: { list: () => vault.list(manager), get: id => vault.get(manager, id), save: (entry, version) => vault.save(manager, entry, version) },
};
let sent, saved, copied, pending, board = "";
const entries = createEntries({ service: () => service, clipboard: { async copy(text) { copied = text; } } });
const named = (root, name) => root.all().find(node => node.attrs.name === name);
const has = (root, label) => root.all().some(node => node.children.includes(label));
const context = t => ({ t, state: { language: t === es ? "es" : "en", waiting: 1, hello: t === es, sshBusy: true, sshOwn: null } });
Object.assign(bridge, {
  entrySave: payload => { check(accepts("entrySave", payload)); sent = payload; return entries.save(payload.entry, payload.expected); },
  entryDiscard: async () => entries.discard(),
  entryCopy: ({ id, part }) => pending = entries.copy(id, part),
  entryCopySelection: ({ text }) => pending = entries.copySelection(text),
  entryReveal: ({ id, part }) => entries.reveal(id, part),
  entryCode: ({ id }) => entries.code(id),
  entryPaste: async () => ({ ok: true, text: board }),
});
// The servers live in a throwaway home's SSH config, never the real one.
const PIPE = "\\\\.\\pipe\\vault-test-agent", CONFIG = "Host server\n  HostName 10.0.0.2\n  User ana\n";
await mkdir(join(home, "ssh", ".ssh"), { recursive: true }); await writeFile(join(home, "ssh", ".ssh", "config"), CONFIG, "utf8");
const hosts = createSshHosts({ home: join(home, "ssh"), pipe: () => PIPE, ssh: null, publicKey: async id => value(await get(id), "publicKey") });
const result = async work => { try { return { ok: true, ...(await work) }; } catch (error) { return { ok: false, code: error?.code ?? "unavailable" }; } };
Object.assign(bridge, {
  sshHosts: payload => { check(accepts("sshHosts", payload)); return result(hosts.list(payload.id)); },
  sshHostUse: payload => { check(accepts("sshHostUse", payload)); return result(hosts.use(payload.id, payload.host)); },
  sshHostAdd: payload => { check(accepts("sshHostAdd", payload)); return result(hosts.add(payload.id, payload.host, payload.address, payload.user)); },
  sshHostDrop: payload => { check(accepts("sshHostDrop", payload)); return result(hosts.drop(payload.id, payload.host)); },
});
const settle = () => new Promise(resolve => setTimeout(resolve, 30));
/** The banner is drawn after a read of the ssh config from disk, which a loaded machine can delay past one settle: wait for the drawing itself, never longer than five seconds. */
const drawn_ = async ready => { for (let tries = 0; tries < 170 && !ready(); tries++) await settle(); };
window.setInterval = () => undefined;
const form = (t, entry) => {
  sent = saved = undefined;
  const pane = formPane(context(t), { kind: "ssh", entry, hooks: { saved(id) { saved = id; } } });
  const { root } = pane;
  return { root, dispose: pane.dispose, input: name => named(root, name), press: label => root.querySelectorAll("button").find(button => button.children.includes(label)).fire("click"), submit: () => root.fire("submit") };
};
/** Every piece of text the form draws: a key that is hidden must not be in it. */
const drawn = root => root.all().flatMap(node => node.children.filter(child => typeof child === "string")).join("\n");
/** The start of an OpenSSH private key, encrypted with `cipher`: enough for the form to tell whether to ask for the passphrase. */
const opensshHead = cipher => { const name = Buffer.from(cipher), size = Buffer.alloc(4); size.writeUInt32BE(name.length); return `-----BEGIN ${"OPENSSH PRIVATE KEY"}-----\n${Buffer.concat([Buffer.from("openssh-key-v1\0"), size, name, Buffer.alloc(40)]).toString("base64")}\n-----END OPENSSH PRIVATE KEY-----`; };
const get = async id => (await service.entries.get(id)).entry;
const value = (entry, id) => entry.fields.find(item => item.id === id).value;
try {
  await vault.create(randomUUID());
  check(ADD_ORDER.at(-1) === "ssh");
  const generated = form(en);
  check(generated.input("title").attrs.placeholder === "Server, GitHub" && has(generated.root, "Import"));
  await generated.input("title").insert("Server");
  await generated.press("Generate");
  await generated.press(en.fieldLabel("totp")); await generated.input("totp").insert("GEZDGNBVGY3TQOJQ");
  await generated.press(en.fieldLabel("note")); await generated.input("note").insert("Synth");
  // An SSH entry takes an own field too, such as the password of the server, and its icon can be chosen.
  check(!!generated.root.querySelector(".pickicon"));
  const serverPassword = randomUUID();
  await generated.press(en.fieldLabel("other")); await generated.input("field-name").insert("Password"); await generated.input("field-value").insert(serverPassword);
  await generated.submit();
  check(saved && sent.expected === 0 && !Object.keys(sent.entry.ssh).length && sent.entry.fields.length === 1);
  const first = await get(saved), secret = value(first, "privateKey");
  check(first.kind === "ssh" && value(first, "type") === "Ed25519" && value(first, "publicKey").endsWith(" Server"));
  check(first.fields.map(field => field.name || field.id).join() === "privateKey,publicKey,fingerprint,type,Password" && first.fields[4].secret && first.fields[4].value === serverPassword);
  generated.dispose();
  const passphrase = randomUUID();
  const encrypted = generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8", cipher: "aes-256-cbc", passphrase });
  const imported = form(es);
  check(imported.input("title").attrs.placeholder === "Servidor, GitHub" && has(imported.root, "Generar"));
  await imported.input("title").insert("GitHub"); await imported.press("Importar");
  const paste = imported.input("ssh-paste"), show = imported.input("ssh-show"), phrase = imported.input("passphrase"), keyView = imported.root.querySelector(".nkey");
  // Empty: only Paste and Browse, no key and no Show.
  check(paste.children.includes("Pegar") && imported.input("ssh-browse").children.includes("Examinar") && keyView.hidden && show.hidden);
  await imported.submit(); check(!sent && paste.attrs["aria-invalid"] === "true");
  board = "invalid"; await paste.fire("click"); await imported.submit();
  check(!saved && paste.closest(".nrow").querySelector(".nerr").textContent === es.sshError("ssh_invalid"));
  // A plain key shows its first and last lines with dots between them; Show draws it whole, and Hide takes it away again.
  board = `\r\n${secret}\r\n`; await paste.fire("click");
  const body = secret.trim().split("\n").slice(1, -1).join("");
  check(!keyView.hidden && !show.hidden && show.children.includes("Mostrar") && drawn(keyView).includes(secret.trim().split("\n")[0]) && !drawn(imported.root).includes(body.slice(0, 20)) && phrase.closest(".nrow").hidden);
  await show.fire("click"); check(show.children.includes("Ocultar") && show.attrs["aria-pressed"] === "true" && drawn(keyView).includes(body));
  await show.fire("click"); check(show.children.includes("Mostrar") && !drawn(imported.root).includes(body.slice(0, 20)));
  // An encrypted key asks for its passphrase as soon as it is pasted: PKCS#8, and OpenSSH by the cipher it names.
  board = opensshHead("aes256-ctr"); await paste.fire("click"); check(!phrase.closest(".nrow").hidden && document.activeElement === phrase);
  board = opensshHead("none"); await paste.fire("click"); check(phrase.closest(".nrow").hidden);
  board = encrypted; await paste.fire("click");
  check(!phrase.closest(".nrow").hidden && document.activeElement === phrase);
  await imported.submit();
  check(!saved && phrase.closest(".nrow").querySelector(".nerr").textContent === es.sshError("ssh_passphrase"));
  await phrase.insert(randomUUID()); await imported.submit();
  check(!saved && !phrase.value && phrase.closest(".nrow").querySelector(".nerr").textContent === es.sshError("ssh_wrong"));
  check((await service.entries.list()).length === 1);
  await phrase.insert(passphrase); await imported.submit();
  check(saved && keyView.hidden && !phrase.value && value(await get(saved), "privateKey") === sshKey(encrypted, passphrase).privateKey);
  imported.dispose();
  const file = form(en);
  await file.input("title").insert("File"); await file.press("Import");
  file.input("ssh-file").files = [new File([secret], "synthetic")];
  await file.input("ssh-file").fire("change"); await file.submit();
  check(saved && value(await get(saved), "privateKey") === secret);
  file.dispose();
  const list = await entries.list(), opened = (await entries.open(first.id)).entry;
  check(visible([...list.entries, { kind: "key" }], "ssh", "").length === 3);
  check(!JSON.stringify([list, opened]).includes(secret));
  for (const t of [en, es]) {
    check(t.sub("ssh", "", 0) === "SSH" && t.filterName("ssh") === "SSH");
    const pane = entryPane(context(t), opened, { toast() {} });
    try {
      const rows = pane.root.querySelectorAll(".frow"), labels = rows.map(row => row.querySelector(".label").children[0]);
      check(labels.slice(0, 4).join() === (t === en ? "Private key,Public key,Fingerprint,Type" : "Clave privada,Clave pública,Huella,Tipo"));
      check(labels[4] === "Password" && labels[5] === t.oneTimeCode && labels[6] === t.noteLabel && has(pane.root, "SSH"));
      // Another program is the agent and Vault has no pipe of its own: a yellow banner, nothing to add.
      const agent = pane.root.querySelector(".sshagent"); await settle();
      check(has(pane.root, t.sshBusy) && !agent.hidden && agent.querySelector(".alert.warn") && !agent.querySelector("button"));
      // With Vault's own pipe and no server yet: the banner says why and offers Add.
      pane.sshStatus(true, PIPE); await drawn_(() => has(pane.root, t.sshNoHost));
      const banner = agent.querySelector(".alert.warn");
      check(has(pane.root, t.sshNoHost) && has(pane.root, t.sshNoHostWhy) && has(banner.querySelector("button"), t.sshAdd) && banner.querySelector("button").classList.contains("primary"));
      // Once a server uses the key, the servers are listed with Remove; removing brings the banner back and the config back as it was.
      await hosts.use(opened.id, "server"); pane.sshStatus(false, PIPE); pane.sshStatus(true, PIPE); await drawn_(() => has(pane.root, "ana@10.0.0.2"));
      check(!agent.querySelector(".alert") && has(pane.root, t.sshHosts) && has(pane.root, "server") && has(pane.root, "ana@10.0.0.2"));
      // Revoke sits on the server's row of the shared table, named for the server.
      const access = pane.root.querySelector(".access"); check(!access.hidden && has(access, t.sshHosts) && !access.querySelector(".tab"));
      await access.querySelectorAll("button").find(button => button.getAttribute("aria-label") === (t === es ? "Quitar server" : "Remove server")).fire("click"); await drawn_(() => access.hidden); check(access.hidden);
      // With an app that may read it as well, the servers and the apps share the table as two tabs: Add on the servers' tab, the note and the app on the apps'.
      let revoked; Object.assign(bridge, { keyUsage: async () => ({ ok: true, usage: [] }), keyRevoke: async o => { revoked = o; return { ok: true }; } });
      const both = entryPane(context(t), { ...opened, apps: ["lyra"] }, { toast() {}, changed() {} });
      try {
        await hosts.use(opened.id, "server"); both.sshStatus(true, PIPE); await settle();
        const table = both.root.querySelector(".access"), add = () => table.querySelectorAll("button").find(button => button.getAttribute("aria-label") === t.sshAdd);
        let tabs = table.querySelectorAll(".tab");
        check(!table.hidden && tabs.length === 2 && tabs[0].getAttribute("aria-selected") === "true" && has(table, "ana@10.0.0.2") && add() && !has(table, t.keyInfo));
        await tabs[1].fire("click"); tabs = table.querySelectorAll(".tab");
        check(tabs[1].getAttribute("aria-selected") === "true" && has(table, "Lyra") && has(table, t.keyInfo) && !add() && !has(table, "ana@10.0.0.2"));
        await table.querySelector(".revoke").fire("click"); check(revoked?.app === "lyra" && revoked?.entry === opened.id);
      } finally { both.dispose(); await hosts.drop(opened.id, "server"); }
      check(has(pane.root, t.sshNoHost) && await readFile(join(home, "ssh", ".ssh", "config"), "utf8") === CONFIG);
      pane.sshStatus(false, PIPE); await settle(); check(agent.hidden);
      pane.sshStatus(false, null); await settle(); check(agent.hidden);
      const hidden = rows[0].querySelector(".value"), eye = rows[0].querySelector("button");
      check(/^•+$/.test(hidden.textContent)); await eye.fire("click"); check(hidden.textContent === secret);
      await eye.fire("click"); check(/^•+$/.test(hidden.textContent));
      check(rows[1].classList.contains("public-key") && rows[1].querySelectorAll("button").length === 1);
      for (const [row, expected] of [[rows[0], secret], [rows[1], value(first, "publicKey")]]) {
        copied = undefined; await row.fire("keydown", { key: "Enter" }); await pending; check(copied === expected);
      }
    } finally { pane.dispose(); }
  }
  const edit = form(en, opened);
  check(!edit.input("privateKey") && !edit.input("publicKey") && !has(edit.root, "Generate") && !has(edit.root, "Import"));
  edit.input("title").value = "Changed"; await edit.input("title").fire("input"); await edit.submit();
  // An edit sends the own field as it was (its value not loaded) and never the fields of the key; the icon can change.
  check(saved === first.id && sent.expected === 1 && sent.entry.fields.length === 1 && sent.entry.fields[0].value === undefined && !sent.entry.ssh);
  check(!accepts("entrySave", { ...sent, entry: { ...sent.entry, ssh: {} } }));
  check(!accepts("entrySave", { ...sent, entry: { ...sent.entry, fields: [{ id: "PrivateKey", name: "", secret: true, value: "x" }] } }) && !accepts("entrySave", { ...sent, entry: { ...sent.entry, files: [] } }));
  const pictured = { ...sent, expected: 2, entry: { ...sent.entry, icon: "glyph:server:#4f8cff" } };
  check(accepts("entrySave", pictured) && (await entries.save(pictured.entry, pictured.expected)).ok && (await get(first.id)).icon === "glyph:server:#4f8cff");
  // The server calls take exactly their keys: an entry id, a server name and, for a new one, an address and a user.
  check(!accepts("sshHosts", { id: "x" }) && !accepts("sshHostUse", { id: first.id }) && !accepts("sshHostUse", { id: first.id, host: "" }) && !accepts("sshHostDrop", { id: first.id, host: "s", extra: 1 }));
  check(accepts("sshHostAdd", { id: first.id, host: "s", address: "10.0.0.1", user: "" }) && !accepts("sshHostAdd", { id: first.id, host: "s", address: "10.0.0.1" }) && !accepts("sshHostAdd", { id: first.id, host: "s", address: "10.0.0.1", user: "x".repeat(65) }));
  check(!accepts("entrySave", { ...sent, entry: { ...sent.entry, fields: first.fields } }));
  const after = await get(saved);
  check(value(after, "privateKey") === secret && value(after, "publicKey").endsWith(" Changed") && after.note === first.note && after.totp === first.totp && value(after, first.fields[4].id) === serverPassword);
  edit.dispose();
  const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  for (const type of ["pkcs1", "pkcs8", "encrypted"]) {
    const binary = form(en); await binary.input("title").insert("Binary"); await binary.press("Import");
    const data = rsa.export({ format: "der", ...type === "encrypted" ? { type: "pkcs8", passphrase, cipher: "aes-256-cbc" } : { type } });
    binary.input("ssh-file").files = [new File([data], "synthetic.der")];
    await binary.input("ssh-file").fire("change"); await binary.submit();
    if (type === "encrypted") { check(!saved && !binary.input("passphrase").closest(".nrow").hidden); await binary.input("passphrase").insert(passphrase); await binary.submit(); }
    check(saved && value(await get(saved), "privateKey") === rsa.export({ type: "pkcs8", format: "pem" }));
    binary.dispose();
  }
} finally { entries.forget(); vault.memory.lock(); await rm(home, { recursive: true, force: true }); }

for (const mode of ["password", "hello", "deny", "close"]) {
  const t = mode === "hello" ? es : en, id = randomUUID(), password = randomUUID();
  const prompt = { id, kind: "ssh", app: { id: "ssh", name: "OpenSSH" }, summary: { entry: randomUUID(), label: "Server" }, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60000).toISOString() };
  const waiting = { ...prompt, id: randomUUID(), kind: "unlock", app: { id: "ssh-" + "a".repeat(32), name: "OpenSSH" }, summary: { reason: null } };
  let proof; const dismissed = [];
  const service = {
    status: async () => ({ created: true, unlocked: mode !== "close" }), erase: { progress: async () => undefined },
    prompts: { list: async () => mode === "close" ? [prompt, waiting] : [prompt], dismiss: async key => { dismissed.push(key); } }, close: async () => {},
    sshApprove: async (key, data) => { check(key === id); proof = data; },
  };
  const link = createLink({ connect: async () => service, handle: () => "123" });
  Object.assign(bridge, { keyApprove: o => link.keyApprove(o.id, o.password), keyApproveWithHello: o => link.keyApproveWithHello(o.id), dismissPrompt: o => link.dismiss(o.id) });
  view.sync = async () => {};
  let dialog;
  try {
    link.start(); await new Promise(resolve => setImmediate(resolve));
    const shown = link.snapshot().prompt;
    check(shown?.kind === "ssh");
    dialog = request(context(t), shown);
    // Show the whole card above the buttons, as required before either proof can be sent.
    Object.defineProperty(dialog.root.querySelector("form"), "isConnected", { value: true });
    dialog.root.querySelector(".rdock").getBoundingClientRect = () => ({ top: 100, height: 40 });
    await Promise.resolve();
    check(has(dialog.root, t === en ? "Use SSH key" : "Usar clave SSH") && has(dialog.root, "OpenSSH") && has(dialog.root, "Server") && has(dialog.root, t.sshKey));
    check(has(dialog.root, t.allow) && has(dialog.root, t.deny));
    if (mode === "deny") await dialog.root.querySelector(".answers").querySelector("button").fire("click");
    if (mode === "password" || mode === "hello") {
      if (mode === "password") await named(dialog.root, "password").insert(password);
      await dialog.root.querySelector("form").onsubmit({ preventDefault() {} });
      check(mode === "password" ? proof?.password === password : proof?.hwnd === "123");
    }
  } finally { dialog?.dispose(); await link.stop(); }
  check(mode === "deny" || mode === "close" ? dismissed.includes(id) && !proof : !dismissed.length);
  if (mode === "close") check(dismissed.includes(waiting.id));
}

// The card of an app never allowed: what it may do in one row, the same two answers, and no "how long".
for (const t of [en, es]) {
  const base = { id: randomUUID(), kind: "app", expiresAt: new Date(Date.now() + 60000).toISOString() };
  for (const [reads, id, name, glyph, subtitle, what, note] of [
    ["agent", "codex", "Codex", "bot", t.appAgentSub, t.appAgentReads, t.appAgentNote],
    ["browser", "browser-edge", "Edge", "globe", t.appBrowserSub, t.appBrowserReads, t.appBrowserNote],
    ["app", "field-notes", "Field Notes", "layers", "field-notes", t.appAllReads, t.appAllNote]]) {
    const card = request(context(t), { ...base, app: { id, name }, reads });
    try {
      for (const text of [t.appAsk(name), subtitle, what, note, t.allow, t.deny]) check(has(card.root, text));
      check(!has(card.root, t.unlockAllow) && !card.root.all().some(node => node.classList.contains("allow-row")) && glyphOf({ kind: "app", reads }) === glyph);
    } finally { card.dispose(); }
  }
  const locked = request({ ...context(t), state: { ...context(t).state, unlocked: false } }, { ...base, app: { id: "browser-edge", name: "Edge" }, reads: "browser" });
  try { check(has(locked.root, t.unlockAllow)); } finally { locked.dispose(); }
  const same = ["first-app", "second-app"].map(id => ({ ...base, id: randomUUID(), app: { id, name: "Edge" }, reads: "app" }));
  const review = drawn(reviewList(t, same, new Set(), new Set(), () => {}));
  check(same.every(prompt => review.includes(prompt.app.id)));
}
check(es.appAsk("Edge") === "Permitir Edge" && en.appAsk("Edge") === "Allow Edge");

// The card that unlocks and connects names no key: its title is its own, its subtitle is the program alone, and an unlock card of an SSH program never shows the hash id.
for (const t of [en, es]) {
  const base = { id: randomUUID(), app: { id: "ssh-" + "a".repeat(32), name: "OpenSSH" }, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const shut = request(context(t), { ...base, kind: "ssh", entry: "", label: "" }), plain = request(context(t), { ...base, kind: "unlock", reason: null }),
    named = request(context(t), { ...base, kind: "ssh", entry: randomUUID(), label: "Server" }), create = request(context(t), { ...base, kind: "signcreate", name: "Release" }), permit = request(context(t), { ...base, kind: "permission", permission: "import" });
  try {
    check(t.sshUnlockAsk === (t === en ? "Unlock and connect" : "Desbloquear y conectar"));
    check(has(shut.root, t.sshUnlockAsk) && !has(shut.root, t.sshAsk) && has(shut.root, "OpenSSH"));
    check(!shut.root.all().some(node => node.children.some(child => typeof child === "string" && child.includes("ssh-aaaa"))));
    check(has(plain.root, t.unlockAsk) && has(plain.root, "OpenSSH"));
    // The sentence about adding passwords belongs to the import permission alone.
    for (const [card, note] of [[shut, false], [plain, false], [named, false], [create, false], [permit, true]]) check(has(card.root, t.permissionNote) === note);
    check(!plain.root.all().some(node => node.children.some(child => typeof child === "string" && child.includes("ssh-aaaa"))));
  } finally { for (const card of [shut, plain, named, create, permit]) card.dispose(); }
}
