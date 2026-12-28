import { FIELD_KEYS, type Entry } from "vault-core";
import { ServiceError } from "./errors.ts";
import { sshKey } from "./ssh-key.ts";

/** Rebuild the public fields even on restore or sync. A missing private key must never generate a replacement. */
export function sshFields(entry: Entry) {
  const secret = entry.fields.find(field => field.id === "privateKey");
  if (!secret?.secret || !secret.value) throw new ServiceError("ssh_invalid");
  const values = sshKey(secret.value, undefined, entry.title);
  const fields = Object.entries(values).map(([id, value]) => ({ id, value, name: "", secret: id === "privateKey" }));
  const extra = entry.fields.filter(field => !FIELD_KEYS.ssh.some(id => id.toLowerCase() === field.id.toLowerCase()));
  if (fields.length + extra.length > 100 || values.privateKey.length > 32000) throw new ServiceError("invalid");
  return [...fields, ...extra];
}
