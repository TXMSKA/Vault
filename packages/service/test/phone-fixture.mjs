import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { b64u } from "../src/protocol/b64u.js";
import { PAIR_CHALLENGE_PREFIX } from "../src/protocol/labels.js";
const sha = x => createHash("sha256").update(x).digest();
// A tiny CBOR encoder and the software authenticator the phone tests share.
const head = (type, n) => n < 24 ? Buffer.from([(type << 5) | n]) : n < 256 ? Buffer.from([(type << 5) | 24, n]) : Buffer.from([(type << 5) | 25, n >> 8, n & 255]);
const cInt = n => n >= 0 ? head(0, n) : head(1, -1 - n), cBytes = b => Buffer.concat([head(2, b.length), b]), cText = s => { const b = Buffer.from(s); return Buffer.concat([head(3, b.length), b]); };
const cMap = pairs => Buffer.concat([head(5, pairs.length), ...pairs.flat()]);
/** A software authenticator (P-256, CBOR attestation and assertion) for one RP. */
export function authenticator(ORIGIN, RP) {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" }), credId = randomBytes(16), jwk = publicKey.export({ format: "jwk" });
  const cose = alg => cMap([[cInt(1), cInt(2)], [cInt(3), cInt(alg)], [cInt(-1), cInt(1)], [cInt(-2), cBytes(Buffer.from(jwk.x, "base64url"))], [cInt(-3), cBytes(Buffer.from(jwk.y, "base64url"))]]);
  let counter = 0;
  return {
    privateKey, credentialId: b64u(credId), jwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }, counter: () => counter,
    create({ pairId, origin = ORIGIN, rpId = RP, challenge, flags = 0x45, alg = -7 }) {
      const authData = Buffer.concat([sha(rpId), Buffer.from([flags]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([0, credId.length]), credId, cose(alg)]);
      const attestation = cMap([[cText("fmt"), cText("none")], [cText("attStmt"), cMap([])], [cText("authData"), cBytes(authData)]]);
      return { credentialId: b64u(credId), attestationObject: b64u(attestation), clientDataJSON: b64u(Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: challenge ?? b64u(sha(PAIR_CHALLENGE_PREFIX + pairId)), origin, crossOrigin: false }))) };
    },
    get({ reqJson, origin = ORIGIN, rpId = RP, challenge, flags = 0x05, counter: c, key = privateKey, credentialId }) {
      const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: challenge ?? b64u(sha(reqJson)), origin, crossOrigin: false })), count = Buffer.alloc(4); count.writeUInt32BE(c ?? ++counter);
      const authData = Buffer.concat([sha(rpId), Buffer.from([flags]), count]);
      return { credentialId: credentialId ?? b64u(credId), authenticatorData: b64u(authData), clientDataJSON: b64u(clientData), signature: b64u(sign("sha256", Buffer.concat([authData, sha(clientData)]), { key, dsaEncoding: "der" })) };
    },
  };
}
