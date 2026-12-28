// Builds Vault's Microsoft Store package, build/release/Vault-x64.msix, from the unpacked app that npm run dist leaves in build/release/win-unpacked (npm run store).
// The package is not signed: the Store signs what it publishes. It needs the Windows SDK's makeappx.exe (Windows Kits 10).
// The app goes under app\ in the package, the tiles under assets\, and packages/app/installer/appx-manifest.xml becomes AppxManifest.xml.
// The Store takes versions as four numbers with the last one 0: 1.3.0-beta.1 is 1.3.1.0 (patch * 100 + beta number), 1.3.0 is 1.3.100.0.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url)), release = join(root, "build", "release"), unpacked = join(release, "win-unpacked"), work = join(release, "store");
const fail = message => { console.error(message); process.exit(1); };
if (process.platform !== "win32") fail("The Store package is built on Windows.");
if (!existsSync(join(unpacked, "Vault.exe"))) fail("There is no unpacked app. Run npm run dist first.");
if (!existsSync(join(unpacked, "lib", "helper", "bin", "vault-passkey.exe"))) fail("The unpacked app has no passkey provider.");
const kits = "C:\\Program Files (x86)\\Windows Kits\\10\\bin";
const makeappx = existsSync(kits) ? readdirSync(kits).filter(name => /^10\.\d+\.\d+\.\d+$/.test(name)).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).reverse().map(name => join(kits, name, "x64", "makeappx.exe")).find(existsSync) : undefined;
if (!makeappx) fail("The Windows SDK's makeappx.exe was not found.");
const version = String(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version).match(/^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/);
if (!version) fail("The version in package.json is not 1.2.3 or 1.2.3-beta.4.");
const build = Number(version[3]) * 100 + (version[4] === undefined ? 100 : Number(version[4]));
if (version[4] !== undefined && Number(version[4]) > 99 || build > 65535) fail("The version does not fit a Store version.");
const storeVersion = `${version[1]}.${version[2]}.${build}.0`;

rmSync(work, { recursive: true, force: true }); mkdirSync(join(work, "assets"), { recursive: true });
// The tiles, drawn from Vault's icon at the sizes the manifest names.
const icon = join(root, "assets", "icon", "vault-icon-512.png"), tiles = [["StoreLogo", 50], ["Square150x150Logo", 150], ["Square44x44Logo", 44]];
const draw = tiles.map(([name, size]) => `$b = New-Object System.Drawing.Bitmap ${size}, ${size}; $g = [System.Drawing.Graphics]::FromImage($b); $g.InterpolationMode = 'HighQualityBicubic'; $g.DrawImage($i, 0, 0, ${size}, ${size}); $b.Save('${join(work, "assets", `${name}.png`)}', [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $b.Dispose()`).join("; ");
const drawn = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -AssemblyName System.Drawing; $i = [System.Drawing.Image]::FromFile('${icon}'); ${draw}; $i.Dispose()`], { windowsHide: true, stdio: "inherit" });
if (drawn.status !== 0 || tiles.some(([name]) => !existsSync(join(work, "assets", `${name}.png`)))) fail("The tiles were not drawn.");
writeFileSync(join(work, "AppxManifest.xml"), readFileSync(join(root, "packages", "app", "installer", "appx-manifest.xml"), "utf8").replaceAll("${version}", storeVersion));

const lines = ["[Files]", `"${join(work, "AppxManifest.xml")}" "AppxManifest.xml"`, ...tiles.map(([name]) => `"${join(work, "assets", `${name}.png`)}" "assets\\${name}.png"`)];
const walk = folder => { for (const item of readdirSync(folder)) { const path = join(folder, item); if (statSync(path).isDirectory()) walk(path); else lines.push(`"${path}" "app\\${relative(unpacked, path)}"`); } };
walk(unpacked);
writeFileSync(join(work, "mapping.txt"), `${lines.join("\r\n")}\r\n`);
const output = join(release, "Vault-x64.msix");
rmSync(output, { force: true });
const packed = spawnSync(makeappx, ["pack", "/o", "/f", join(work, "mapping.txt"), "/p", output], { windowsHide: true, stdio: "inherit" });
if (packed.status !== 0 || !existsSync(output)) fail("makeappx did not build the package.");
console.log(`Vault-x64.msix ${storeVersion}`);
