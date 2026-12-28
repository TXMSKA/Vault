// Web Push as this computer sends it: the RFC test vectors (8291 appendix A, 8292 section 2.4), which endpoints are accepted, and one send to a local
// push service that decrypts it with its own code.
import "../../../test/guard.mjs";
import assert from "node:assert/strict";
import { createPublicKey, createECDH, generateKeyPairSync, verify } from "node:crypto";
import { encryptPush, pushEndpoint, pushTarget, sendPush, vapidHeader } from "../src/push.ts";
import { readVapid, startPush, subscriber } from "../../../remote/test/push-fake.mjs";

const from = value => Buffer.from(value, "base64url");
let checks = 0;
const check = Object.fromEntries(["equal", "deepEqual", "ok", "throws", "rejects"].map(name => [name, (...args) => { checks++; return assert[name](...args); }]));

// ---- RFC 8291, appendix A -------------------------------------------------------------------------------------------------------------------------
const body = encryptPush(Buffer.from("When I grow up, I want to be a watermelon"), from("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"), from("BTBZMqHH6r4Tts7J_aSIgg"),
  { salt: from("DGv6ra1nlYgDCS1FRnbzlw"), privateKey: from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw") });
check.equal(body.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");

// ---- RFC 8292, section 2.4: the example verifies, and ours has the same shape and verifies the same way --------------------------------------------
const example = "vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA, k=BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs";
const rfc = readVapid(example);
check.deepEqual(rfc.header, { typ: "JWT", alg: "ES256" });
check.deepEqual(rfc.claims, { aud: "https://push.example.net", exp: 1453523768, sub: "mailto:push@example.com" });
const pair = generateKeyPairSync("ec", { namedCurve: "P-256" }), jwk = pair.privateKey.export({ format: "jwk" });
const ours = readVapid(vapidHeader("https://push.example.net", "https://vault.txmska.com", jwk, 1_453_000_000_000));
check.deepEqual(ours.header, rfc.header);
check.deepEqual(ours.claims, { aud: "https://push.example.net", exp: 1453000000 + 43200, sub: "https://vault.txmska.com" });
check.equal(ours.k, Buffer.concat([Buffer.from([4]), from(jwk.x), from(jwk.y)]).toString("base64url"));

// ---- where a push may go --------------------------------------------------------------------------------------------------------------------------
for (const url of ["https://fcm.googleapis.com/fcm/send/abc", "https://updates.push.services.mozilla.com/wpush/v2/abc", "https://web.push.apple.com/abc", "https://db5p.notify.windows.com/w/?token=abc"]) check.ok(pushEndpoint(url), url);
for (const url of ["http://fcm.googleapis.com/x", "https://fcm.googleapis.com:8443/x", "https://a.fcm.googleapis.com/x", "https://fcm.googleapis.com.evil.example/x", "https://notify.windows.com/x", "https://evilnotify.windows.com/x", "https://user@web.push.apple.com/x", "https://127.0.0.1/x", "http://127.0.0.1:1/x", "not a url", 5, "https://web.push.apple.com/" + "a".repeat(3000)]) check.equal(pushEndpoint(url), null, String(url).slice(0, 60));
check.ok(pushEndpoint("http://127.0.0.1:9/x", ["http://127.0.0.1:9"]));

// ---- a subscription as a phone sends it ------------------------------------------------------------------------------------------------------------
const phone = subscriber(), good = { type: "push", endpoint: "https://web.push.apple.com/abc", p256dh: phone.p256dh, auth: phone.auth, key: jwk };
check.equal(pushTarget(good).endpoint, good.endpoint);
for (const bad of [{ endpoint: "https://example.test/x" }, { p256dh: "AAAA" }, { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString("base64url") }, { auth: "AAAA" }, { key: { ...jwk, d: undefined } }, { key: null }]) check.equal(pushTarget({ ...good, ...bad }), null);

// ---- one send ----------------------------------------------------------------------------------------------------------------------------------------
const push = await startPush();
try {
  const target = { endpoint: `${push.origin}/send/1`, p256dh: phone.p256dh, auth: phone.auth, key: jwk }, options = { subject: "https://vault.txmska.com", ttl: 61.9, topic: "t".repeat(32), now: Date.now(), allowed: [push.origin] };
  check.equal(await sendPush(target, { v: 1, computer: "Test PC" }, options), 201);
  const sent = push.got[0];
  check.equal(sent.headers.ttl, "61"); check.equal(sent.headers.urgency, "high"); check.equal(sent.headers.topic, "t".repeat(32)); check.equal(sent.headers["content-encoding"], "aes128gcm");
  check.equal(readVapid(sent.headers.authorization).claims.aud, push.origin);
  check.deepEqual(JSON.parse(phone.decrypt(sent.body).toString()), { v: 1, computer: "Test PC" });
  // A redirect is not followed.
  push.control.status = 307; push.control.headers = { Location: `${push.origin}/elsewhere` };
  check.equal(await sendPush(target, {}, options), 307); check.equal(push.got.length, 2);
  await check.rejects(sendPush(target, {}, { ...options, allowed: [] }));
  push.control.hold = true;
  const stop = new AbortController(); setTimeout(() => stop.abort(), 100);
  await check.rejects(sendPush(target, {}, { ...options, signal: stop.signal }));
} finally { await push.close(); }
console.log(`Vault push: ${checks} checks passed.`);
