// Copies the shared protocol modules (remote/protocol) to the two places that use them: the phone app and the Vault service.
// The copies are byte-identical; remote/protocol/copies.test.mjs checks it. Usage: node remote/sync-protocol.mjs
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const SOURCE = join(here, 'protocol');
export const COPIES = [join(here, 'web', 'protocol'), join(here, '..', 'packages', 'service', 'src', 'protocol')];
export const files = () => readdirSync(SOURCE).filter((name) => name.endsWith('.js') && !name.endsWith('.test.js'));
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  for (const target of COPIES) {
    mkdirSync(target, { recursive: true });
    for (const name of files()) copyFileSync(join(SOURCE, name), join(target, name));
  }
}
