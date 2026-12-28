// Packs build/stage (see scripts/stage.mjs) for Linux: build/release-linux gets vault-linux-x64.tar.gz, install.sh and SHA256SUMS.txt.
// The archive is written by scripts/tar.mjs. The layout holds a copy of the Node that staged it, so it is built on 64-bit x86 Linux with glibc only.
// Usage: node scripts/package-linux.mjs [--check]. --check only says whether this computer can build it; npm run dist:linux runs it first.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LINUX_FILES, SUMS_FILE, sizes, sumsText } from "./release-files.mjs";
import { tar } from "./tar.mjs";

const fail = message => { console.error(message); process.exit(1); };
if (process.argv.length > 3 || process.argv[2] !== undefined && process.argv[2] !== "--check") fail("Usage: node scripts/package-linux.mjs [--check]");
if (process.platform !== "linux" || process.arch !== "x64" || !process.report.getReport().header.glibcVersionRuntime) fail("The Linux package is built on 64-bit x86 Linux with glibc only.");
if (process.argv[2] === "--check") process.exit(0);

const root = fileURLToPath(new URL("../", import.meta.url)), stage = join(root, "build", "stage"), release = join(root, "build", "release-linux");
if (!existsSync(join(stage, "lib", "package.json"))) fail("There is no staged layout. Run node scripts/stage.mjs first.");
const files = folder => readdirSync(folder, { withFileTypes: true }).flatMap(item => item.isDirectory() ? files(join(folder, item.name)) : [join(folder, item.name)]);
rmSync(release, { recursive: true, force: true }); mkdirSync(release, { recursive: true });
const [archive, script] = LINUX_FILES;
writeFileSync(join(release, archive), tar(files(stage), stage));
// A checkout on Windows may give the script CRLF line ends, which sh cannot run.
writeFileSync(join(release, script), readFileSync(join(root, "scripts", script), "utf8").replace(/\r\n/g, "\n"), { mode: 0o755 });
writeFileSync(join(release, SUMS_FILE), sumsText(release, LINUX_FILES));
console.log([`Packed ${release}`, ...sizes(release, LINUX_FILES).map(([name, size]) => `${name}  ${size} bytes`), readFileSync(join(release, SUMS_FILE), "utf8")].join("\n").trimEnd());
