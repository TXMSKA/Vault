# Vault

Vault is the local password service shared by Nebula, Horizon and Nova.
Each app builds its own interface and reaches the same vault through
`vault-client`. Unlocking in one app unlocks it for the others. The service
keeps the data key in memory and encrypts every entry before saving it.

Vault is open source under the Apache License 2.0; see `LICENSE`. Packages
are consumed through local `file:` dependencies and are never published. Node 24 or 26 is required. There are
no runtime dependencies outside the workspaces except the app's `electron-updater`.

## What is here

- `packages/core`: task 001's model, crypto, file store, memory, unlock,
  recovery, redacting logger and Windows Hello adapter, with its tests.
- `packages/service`: a background process on `127.0.0.1`, on a port chosen
  by the system. It owns the shared key, grants and presence leases.
- `packages/client`: discovery, startup, registration, typed calls and
  heartbeat. It builds to ESM JavaScript with declarations and has no
  runtime dependencies. Apps use this package only.
- `packages/cli`: the `vault` developer command. Copy follows the system's
  Spanish or English locale. Passwords and recovery keys use hidden prompts.
- `packages/app`: Vault's own window, an Electron app: first run, unlock, the
  prompts that wait for a person, the entries of every kind, the settings and
  the first-open tips. See The app.
- `packages/extension`: the browser extension, which fills and saves logins through `vault browser-host`. See In
  the browser.
- `packages/helper`: `vault-helper.exe`, the one small native program Vault
  starts on Windows. It does Windows Hello consent and availability, DPAPI,
  the foreground window, private ACLs and the user Path. Vault starts no
  shell for any of them.
- `scripts`: the helper build, the staging script, the console packaging
  with `install.ps1`, the Linux packaging with `install.sh` and the installer packaging; see Install.
- `assets/icon`: the app icon, a brass keyhole on a steel field, as SVG and
  512 and 1024 px PNG. Other documents and repositories take it from here.

The core keeps Nebula's format 1 envelope, `nebula-vault:1:*` encryption
contexts and 600000 PBKDF2 iterations. `env` is an added entry kind; existing
kinds and sealed data stay compatible. Nebula's migration is a later task. The stored kinds never change: an
API key (`apikey`) holds a `key` and the `apps` it is shared with, and a login is shared through a `$apps`
field that exists only while it names an app. The window shows four families (Key, Card, Note, Environment)
and derives them from the stored kind, so older vaults, backups and sync open as before.

## Development

The development dependencies are already installed. Build before starting
so the service can load the core. The service and CLI run TypeScript using
Node's type stripping, straight from the sources. All four packages also build
to JavaScript in `dist/`, which is what an installed copy runs.

```
npm run typecheck
npm test
npm run build
node packages/cli/src/main.ts dev-install
node packages/cli/src/main.ts status
```

`npm run build` also compiles the helper from `packages/helper/src/vault-helper.cs`
into `packages/helper/bin/vault-helper.exe` (ignored by git). It uses the .NET
Framework 4 compiler every Windows 10 and 11 includes, `csc.exe` in
`%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319`, so there is no SDK, package
or download. Other platforms have no helper and skip the step.

Each build has a new hash, and while the helper is unsigned the antivirus can
hold its first run for up to half a minute (28 seconds measured on Windows 11
with Norton). Helper calls therefore allow 60 seconds, `dev-install` runs the
helper once while it protects the data folder, and the client's `connect` and
file token store call it asynchronously, so a host's main thread never waits
on it.

`dev-install` records this checkout's absolute service command, on Windows the
absolute path of the helper too (the optional `helper` field of `install.json`),
and writes a `vault` launcher in the data root's `bin/`. On Windows that folder joins the
user Path; on Linux `~/.local/bin/vault` links to it. With `VAULT_HOME` set
the Path is left alone and the folder is printed. Open a new terminal after
installing. The next
client connection starts it as a hidden detached process with an argument
array. `status` reports a stopped service without starting it. `serve`
runs it in the foreground. The workspace's `vault` executable can also be
used after relinking with `npm install --offline --ignore-scripts`.

The client finds the helper in `VAULT_HELPER` when it is set (tests only), then in
the `helper` field of `<data root>/install.json`, then beside this checkout. It
starts it with an argument array holding one fixed verb, writes the request as one
JSON line on stdin (at most 64 KiB, unknown fields refused) and reads one JSON line
from stdout (at most 64 KiB, exact keys, a time limit of 15 seconds or 2 minutes
for Hello consent). Values never reach arguments, the environment, logs or errors.
The verbs are `hello-available`, `hello-verify`, `dpapi-protect`, `dpapi-unprotect`,
`foreground-window`, `protect-folder`, `check-file`, `user-path-add` and
`user-path-remove`; the core receives the runner from the service and never starts
a process itself.

Hosts add `"vault-client": "file:../Vault/packages/client"` (adjust the
path for their layout). They connect in their trusted Node or Electron main
process and close the client when their window or app closes:

```js
import { connect } from "vault-client";

const vault = await connect({
  app: { id: "horizon", name: "Horizon", kind: "cosmic" },
  tokens: hostTokenStore,
});
// hostTokenStore implements async get() and set(token).
// The host supplies the password through its own hidden input.
await vault.unlock(password);
const rows = await vault.logins("https://example.com");
// Render only the fields the person asks to see.
await vault.close();
```

The client provides `status`, `create`, `unlock`, `recover`, `lock`,
`hello`, `logins`, `entries`, `environment`, `import`, `export`, `restore`,
`apps`, `present` and `close`. A private file token store is the default;
apps can supply their own protected token storage. Never put this client
or its tokens in a renderer or browser page. Do not retry a failed write
blindly: a dropped response can follow a completed write.

## Install

After `npm run build`, `node scripts/stage.mjs [folder]` assembles the installable
layout in `build/stage` (git ignores `build/`). It holds `node.exe`, a copy of the
Node that runs the script, so CI pins the version; `lib/` with the compiled
JavaScript of the core, client, service and CLI, the one `vault-core` link Node
needs and `lib/helper/bin/vault-helper.exe`; `LICENSE`; and this README. No
TypeScript and no development dependency goes in. `node scripts/package-console.mjs`
then fills `build/release` with `vault-x64.zip` (the stage), `install.ps1` and
`SHA256SUMS.txt`, which has a SHA-256 and a file name per line.

People install from a PowerShell prompt with one line:

```
powershell -ExecutionPolicy Bypass -c "irm https://github.com/TXMSKA/Vault/releases/latest/download/install.ps1 | iex"
```

`install.ps1` runs in Windows PowerShell 5.1 and PowerShell 7. It downloads
`SHA256SUMS.txt` and `vault-x64.zip` from the latest GitHub release (a saved copy
run as `.\install.ps1 -Version 0.1.0` takes that release instead), stops when the
zip does not match its sum, unpacks it into `%LOCALAPPDATA%\Programs\Vault` and
runs `vault install` from there. A copy already in that folder first runs its own
`vault uninstall`, which keeps the vault. The script never asks for or handles a
password: the vault is created afterwards with `vault create`.

`vault install` runs from an installed copy and refuses anywhere else. It writes
`install.json` with the copy's `node.exe` as the command, its service as the only
argument, its helper and, when `Vault.exe` sits beside `node.exe` or `--app <path>`
names a file, that app in the optional `app` field (an absolute path, checked like
`helper`). It then writes the launcher and joins the user Path as `dev-install`
does, pointing at the installed `node.exe`, and asks for a new terminal.
`vault uninstall` ends a running service (`run/service.json` names it, and
`/v1/health` must answer with that process), removes `bin/` and its Path entry
through the helper's `user-path-remove`, deletes `install.json` and keeps the
vault data. `vault uninstall --remove-data` also deletes the whole data folder
after a typed `DELETE` (`BORRAR` in Spanish) at a terminal, and refuses without
one. With `VAULT_HOME` set, neither command touches the Path and both print the
folder. The program folder itself stays until it is deleted by hand.

Vault's **Erase** action on the locked screen and in Settings under Data keeps
Vault installed. It removes the vault, Windows Hello for Vault, the sync setup,
the local Cosmic session, app permissions and activity. Vault keeps its app
settings and built-in app registrations and tokens. An external folder that
cannot be reached can keep its encrypted files when **Erase here** is chosen.
**Remove copies** asks Cosmic to erase the cloud copy. The completion notice
reports when Cosmic has closed copies for removal, or when removal could not
be confirmed. Older Cosmic servers can remove only this device's copies.
**Export** saves an encrypted backup before erase.
For uninstalling Vault and deleting its whole data folder, use
`vault uninstall --remove-data`.

### Linux

Vault for Linux is the background service and the `vault` command, for 64-bit x86 with glibc.
It installs for the current user, without sudo:

```
curl -fsSL https://github.com/TXMSKA/Vault/releases/latest/download/install.sh | sh
```

For one version, add `-s -- 0.1.0` after `sh`. `install.sh` needs curl or wget, tar and sha256sum. It
downloads `vault-linux-x64.tar.gz` and `SHA256SUMS.txt` from the release, stops when the archive does
not match its sum, unpacks it into `${XDG_DATA_HOME:-~/.local/share}/vault-app` and runs `vault install`
from there, which links `~/.local/bin/vault`. A copy already there first runs its own `vault uninstall`,
which keeps the vault, and stays aside until the new one is installed: an update that fails or is
interrupted puts it back with its command. One install runs at a time. The script says when
`~/.local/bin` is not on PATH, refuses musl systems, sudo and a data folder reached through a link, and
never asks for a password.

**On a server.** Over SSH, `vault create --kit <file.txt>` creates the vault, `vault unlock` opens it and
`vault approve --terminal` answers, in another terminal, what a program or agent asks for. A phone paired
with `vault phones pair` approves too. To sign in to Cosmic with a browser on another computer, run
`vault sync signin`, open the printed address there, and paste into the command the
`http://127.0.0.1` address that browser ends at. The service keeps running when the terminal closes;
where the system ends a person's processes at logout, `vault status` afterwards says that Vault is
locked, and nothing is lost. `vault uninstall` keeps the data, `vault uninstall --remove-data` deletes it,
and the program folder stays until it is deleted by hand.

**What Linux does not have.** No app window, so a request that only the window answers (`vault ask`,
picking a key) cannot be answered there, and an erase that stops halfway is answered in the terminal, by
`vault erase` itself or by running it again. No Windows Hello: the proof is the master password or a
paired phone. No SSH agent yet: `vault ssh keys`, `generate` and `import` work, and `status`, `use`,
`add`, `hosts` and `drop` say so. The `vault` view copies through `wl-copy` or `xclip` on a desktop;
without them it offers to show the value.

`npm run dist:linux`, on Linux only, builds the packages, stages the layout and writes
`vault-linux-x64.tar.gz`, `install.sh` and their sums into `build/release-linux`.
`node test/linux-install.mjs` then installs from them, against a server on the same computer, into a
temporary home.

### The installer

`npm run dist` builds the packages, stages the layout, packs the console zip, builds
the installer with electron-builder (`packages/app/electron-builder.yml`) and writes
`SHA256SUMS.txt`. Everything lands in `build/release`, and the unpacked app stays in
`build/release/win-unpacked`. Node 24 or 26 on Windows is all it needs; electron-builder
downloads Electron 44.5.1 unless `ELECTRON_OVERRIDE_DIST_PATH` names a folder that
already holds it (the folder is passed as `electronDist`). The packaging dependencies
are exact: `electron-builder` 26.15.3, `@electron/fuses` 2.1.3 (development) and
`electron-updater` 6.8.9 (the app's only runtime dependency).

```
npm ci
npm run dist
```

The release is these files, and `SHA256SUMS.txt` has the SHA-256 of each:

- `Vault-Setup-x64.exe`: the installer, for one user and 64-bit Windows. It needs no
  administrator rights and puts Vault in `%LOCALAPPDATA%\Programs\Vault`, the folder
  `install.ps1` uses, so there is one Vault per computer. It adds a Start-menu shortcut in the Cosmic
  folder and no desktop one. `/S` installs silently. Beside `Vault.exe` it copies the console layout
  (`node.exe`, `lib`, `LICENSE`, `README.md`). Before files are replaced it runs the installed
  copy's `vault uninstall`, which stops the service and keeps the vault; after they are copied it
  runs `vault install --app` on `Vault.exe`, and the install fails with a message if that
  fails. Uninstalling runs `vault uninstall` too and never deletes the vault.
- `Vault-Setup-x64.exe.blockmap` and `latest.yml`: what the updater reads (below).
- `vault-x64.zip` and `install.ps1`: the console install, without the app.
- `vault-linux-x64.tar.gz` and `install.sh`: the install on Linux (above). The release workflow
  builds them on Linux, so `npm run dist` on Windows does not have them and says so.
- `SHA256SUMS.txt`: the sums.

Vault.exe is packed with the Electron fuses Horizon uses (no `ELECTRON_RUN_AS_NODE`, no
`NODE_OPTIONS` or inspector arguments, encrypted cookies, the embedded ASAR integrity check
and `OnlyLoadAppFromAsar` on, extra `file:` privileges off), flipped in
`packages/app/scripts/after-pack.cjs` before anything is signed. `vault-helper.exe` and
`Vault.exe` carry the product name Vault and the version of `package.json` (the helper gets
it from `scripts/build-helper.mjs`).

**Updates.** A packaged Vault (never a development checkout, never a test) checks the
releases of TXMSKA/Vault on GitHub 10 seconds after its window is first shown and every 6 hours
while it runs. It downloads a newer release by itself (a beta build counts: 1.0.0-beta.2 follows 1.0.0-beta.1 and 1.0.0 follows both) and never goes back
to an older version, then asks in a native dialog, in the language of the app: install now (Vault
quits, installs silently and opens again) or later (the question comes back at the next start).
A start only for prompts (`--prompts`) never asks until its window is shown.

**Releases.** `.github/workflows/check.yml` runs, on every push and pull request, the typecheck, the
tests and `npm run dist` on Windows, the app smoke in parts, and on Linux the tests of the core, the
service and the command line, `npm run dist:linux` and the install. Pushing a tag `vX.Y.Z`, where the version is the one in
`package.json` and the commit is on the default branch, runs `.github/workflows/release.yml` in
TXMSKA/Vault only: it builds, tests and, when the repository variable `SIGNPATH_ENABLED` is
`true`, has SignPath sign `Vault.exe`, `vault-helper.exe` and the installer (the secret
`SIGNPATH_API_TOKEN`, the variables `SIGNPATH_ORGANIZATION_ID`, `SIGNPATH_PROJECT_SLUG`,
`SIGNPATH_POLICY_SLUG`, `SIGNPATH_PROGRAMS_CONFIGURATION_SLUG` and
`SIGNPATH_INSTALLER_CONFIGURATION_SLUG`; the policy file is
`.signpath/policies/vault/release-signing.yml`). Without the variable the unsigned files go on.
The last job alone can write to the repository: it makes a draft release for the tag with the
files above and the notes of `docs/release-notes.md`, and a person publishes it. Every action
is pinned to a commit, and every job runs on a GitHub-hosted runner with Node 26.8.2: Windows, and Ubuntu
for the Linux package.

## Storage and access

The data root is `%LOCALAPPDATA%/Cosmic/apps/Vault` on Windows and
`$XDG_DATA_HOME/Cosmic/apps/Vault` or `~/.local/share/Cosmic/apps/Vault` on
Linux. `VAULT_HOME` overrides it for tests. Inside are `install.json`,
`run/service.json`, `run/service.lock`, `settings.json`, `secrets/`, `store/`, `logs/` and `bin/`, and `app/` once the Vault app has run (its own files, not the service's).
The old core default at `Cosmic/vault` is not migrated automatically.

The service protects directories with private Windows ACLs, set and checked by the
helper, for the user, SYSTEM and Administrators, or `0700` on POSIX. Files use `0600` on POSIX.
Bootstrap credentials and CLI token files are private; app token hashes
are stored in `secrets/apps.json` and compared in constant time.

Horizon gets login entries through `logins(origin)` only. Matches use the
exact normalized HTTP or HTTPS origin, including port, without subdomain
or suffix matching. Nova gets `env` entries only. An environment entry's
title is the project name; field IDs are variable names, and every value
must be secret. Nebula, `vault-app` and `vault-cli` get all kinds. Other apps
stay pending until allowed.

A browser running Vault's extension is an app of its own: `browser-edge`, `browser-chrome`,
`browser-opera`, `browser-brave`, `browser-vivaldi` or `browser-chromium`, with the kind `app`
and the name the id gives. Any other `browser-` id is refused. It gets login entries only and never
the import permission, and reaches only status, presence, its own record, lock, the unlock prompt,
the login list and one login, saving a new or changed login, and removing a login it made in the last five
minutes. A save of a login that exists changes its username, password, website and title and nothing else.
It never receives recovery codes, a passkey's private half or the list of apps an entry is shared with.
Its list is not use of Vault (reading one login and saving are), and its presence neither keeps Vault open
nor locks it. See [In the browser](#in-the-browser).

Allowed agents can ask for commands, signatures and entries. They get no entry kinds.
An id that starts with `lyra-` cannot be allowed. Lyra and the other Cosmic callers
(`nebula`, `nova`, `horizon`, `lyra` and `hivem1nd`) are the granted exception
for the Cosmic password provider, specified in `docs/cosmic-password-provider.md`.
Only `vault-app` and `vault-cli` manage apps, recovery, import and export.
Saving or removing checks both the existing and replacement entry kind.
An entry outside the caller's kinds returns 404 on read, update, remove and
environment access, like a missing entry. Lists omit those entries. Horizon
cannot use generic entry reads to bypass origin filtering.

An API key, or a login that names apps in `$apps`, is shared with those apps (Lyra and ONEM1ND); each app reads the
value only after the person approves that entry once, and the approval follows the entry between a login and an API
key, because the id does not change. Only `vault-app` and `vault-cli` change who an entry is shared with: a save by
any other app keeps the stored `$apps` of a login whatever it sends, a list, get or login read by any other app
never contains `$apps`, an API key stays hidden from every app that does not manage, and an import never brings
`$apps` in. A stored entry with a malformed `$apps` still opens and is shared with nobody; the field is checked
when an entry is saved, not when it is read.

These grants are consent and revocation within one user's account. Like
Lyra's bootstrap design, another process running as that user can read the
bootstrap file and claim a trusted app name. This is not a sandbox between
processes of the same user. The service refuses all `Origin` headers,
cross-site fetch metadata and foreign Host headers. Browser code cannot
call it directly. HTTP stays on loopback; values are not sent to a network
service.

Each connection holds a separate presence with a 20 second heartbeat and
60 second expiry. Heartbeats do not count as activity. The key drops after
five minutes without value access, after the last presence leaves or
expires, and on service exit. A short CLI invocation closes its presence
when done, so `unlock` alone locks again if no other app is open. Commands
that need values ask to unlock when necessary. Lock invalidates in-flight
key operations. The service exits when locked after ten minutes without a
present app. A later client connection starts it again, with the vault locked.

Entries and attachment chunks keep task 001's per-file versions, exclusive
write lock, flush and atomic rename. Updates require the expected version;
0 creates an entry. The limits are 4096 entries and 6400 chunks. A
failed multi-entry import or restore can leave some completed writes or
sealed orphan chunks after an I/O failure; rerunning skips duplicates.
There is no multi-file transaction or automatic orphan cleanup.

## Settings, prompts and the app

Four settings belong to the person, kept in `<home>/settings.json` (written atomically and
private like the other files; a missing or unreadable file means the defaults): `idleMinutes`
(1, 5, 15, 30, 60 or 240; 5 by default), `lockWithLastApp` (true by default), `language`
(`system`, `en` or `es`) and `theme` (`system`, `dark` or `light`). `GET /v1/settings` and
`PUT /v1/settings` are for `vault-app` and `vault-cli` only; a change sends all four keys,
every value is checked and unknown keys are refused. The idle time reaches the key already in
memory at once. With `lockWithLastApp` true Vault locks when the last app leaves, as before;
with false it stays unlocked until the idle time runs out. The client has `settings.get()` and
`settings.set(value)`; `vault settings` prints the four and `vault settings set <key> <value>`
changes one. From the console, a longer idle time or `lockWithLastApp` turned off takes the
person's proof (the master password, or Windows Hello), as do `sync leave`, `account disconnect`,
`restore` and `import`; a shorter time and a stricter lock never do, and the window sends none.

The master password is changed by `POST /v1/password/change` (`current`, `next`, `confirm`; the
window and the console, never an agent, never Windows Hello). Only the wrapping of the vault key
is replaced, in one atomic write of the envelope: the vault key, the recovery key and everything
sealed with the vault key stay as they were, Windows Hello keeps its wrapped key (tied to the new
envelope version) and the vault stays unlocked. A wrong current password is `wrong_password` and
counts in the same pause as a wrong unlock. Synced devices take the new envelope with the next
sync, so their master password changes too; a copy of the envelope kept elsewhere (a sync folder's
history, an old copy of the data folder) still opens with the old password.

The service keeps what waits for a person in a queue in memory. An *unlock* prompt is created by
any allowed app or the CLI (`POST /v1/prompts/unlock`, with an optional short plain-text reason)
and is done when Vault is unlocked by any route. A *run* prompt is a pending agent run, so it
leaves the queue when it is approved, rejected or expires. A *permission* prompt is an app asking
for the import permission (`POST /v1/apps/permissions/import/request`); it is done when
`vault-app` or `vault-cli` grants it by naming the app (the `app` field of the existing
`permissions/import` calls, after their own password or Hello proof), and the app proving it for
itself works as before. Each entry has an id, a kind, the asking app, `createdAt`, `expiresAt` and
a summary that holds no secret value (a run's environment is never in it). How long a request waits
is the person's choice (`requestMinutes`, 15 by default). At most 50 prompts wait in all and 5 per
app; more answer 429. Prompts never extend the idle time.

An *app* prompt is an app that was never allowed asking for something: the refused call answers
`pending` with the prompt's id, the client waits for the answer and sends the same call again, and
allowing it takes the same proof as an SSH request (in the window, on a paired phone or with
`vault approve`; never ahead of time). There is one card per app, at most five such cards at once,
the last place stays free for an allowed app, and an app the person denied raises none for five minutes.
`status`, presence, lock and a route the app
could never use raise nothing, and a revoked app raises nothing either. A locked Vault keeps the card.

`GET /v1/status` answers `created`, `unlocked`, `present` and `idleMs` to every app. To `vault-app` and
`vault-cli` it also answers `hello: { available, enabled }`: `enabled` is true when the wrapped Windows Hello key
exists, and `available` is what the helper last said about Hello on this computer. The status never waits for the
helper: it answers what it knows (nothing at first), asks the helper in the background and trusts the answer for a
minute.

`GET /v1/prompts`, for `vault-app` only, answers the waiting list at once or, when it is empty,
holds the call for up to 25 seconds and then answers the list, possibly empty. `POST
/v1/prompts/dismiss` turns one down: the asking app hears `cancelled`, a run is rejected and a
permission is refused. The app that asked follows its prompt with `GET /v1/prompts/wait?id=`
(also up to 25 seconds; `pending`, `done`, `cancelled` or `expired`) and asks again while it is
pending. When a prompt is created, no `vault-app` is present and `install.json` names an `app`
that is an absolute path to an existing file, the service starts it once with `--prompts`
(detached, no shell, not again within 30 seconds); with no app recorded nothing starts.

With the app installed (`install.json` has `app`), a command that needs Vault unlocked (`unlock`,
`get`, `keys`, `import`, `export`, `restore`, and `sync` setup, now, conflicts, restore and dismiss)
creates an unlock prompt, prints one line and waits for the person to answer it in Vault's window
instead of asking for the master password in the terminal. `run` waits for its approval in the
window too, for a person and for an agent, and `vault approve` only says that approvals happen
there. `--terminal` on those commands keeps the terminal flow, so agents and scripts can rely on
it; after `--` the word belongs to the command. Without the app nothing changes: the password is
asked in the terminal and `vault approve` lists the waiting requests.

## Unlocking from a paired phone

A paired phone can unlock a locked Vault with its passkey, once it is allowed. The phone sets it up
first (the sheet after pairing, or its Settings), and it is turned on at the computer with the master
password: in Settings, Security, in the step `vault phones pair` offers, or with
`vault phones unlock <id>`. `vault phones unlock <id> off`, the app or the phone turns it off without a
proof. It needs a passkey that gives a key (the WebAuthn PRF extension); a phone without it says so.

While it is on, a locked Vault with a request waiting asks the phones for an unlock, through the same
relay, and contacts the relay only then. The phone's answer carries a passkey signature over that
request and the phone's part of the key, encrypted for that one request. Vault then stays open exactly
as after `vault unlock`. Rejecting the request on the phone turns down what was waiting. What a locked
Vault needs for this is in `remote-unlock.json` in its home (protected with DPAPI on Windows), which
holds no phone's part of the key, vault key or pairing secret. On Linux that file is only closed to
other users: somebody who copies it can send the phone a false request, so an unlock nobody asked for
is rejected. Removing the phone or erasing the vault
ends it, and after a recovery or a sync that replaces the vault's keys it is allowed again.

A paired device's name can be changed in Settings, Devices (the three dots of its card) or with
`vault phones rename <id> <name>`: 1 to 40 characters on one line, unlocked. Two devices may share a
name. Its icon stays the one of what it was when paired (phone or tablet).

## The app

`packages/app` is Vault's own window, drawn from the approved board in
`docs/flows`. Outside the workspaces it depends on `electron-updater` 6.8.9 (the
update check, see The installer) and, for development, on `electron` 44.5.1,
`electron-builder` 26.15.3 and `@electron/fuses` 2.1.3, all exact. `.npmrc` keeps install scripts off, so installing
does not download the Electron binary: point `ELECTRON_OVERRIDE_DIST_PATH` at an
Electron 44.5.1 folder, or run `node node_modules/electron/install.js` once.
`npm run app` never downloads anything.

```
npm run build
$env:VAULT_HOME = "$env:TEMP\vault-try"   # a throwaway home, unless the real one is meant
npm run app
```

`npm run app` starts the app from this checkout against `VAULT_HOME` (the default
home when it is not set). The app connects as `vault-app`, and the client starts the
service from `install.json` as it does for any app, so run `dev-install` first (it
writes to the same home). Arguments after `--` go to the app; `--prompts` is the one
the service uses: the window stays hidden until a prompt arrives, and the app closes
after 30 seconds if no prompt waits and nobody touches it. A second launch, with or
without it, brings the first window forward. The browser's own files live beside the
home, in `<home>/app`, a folder of its own beside the service's `run`, `secrets`, `store`, `logs`, `bin` and
`sync`, so that `vault uninstall --remove-data`, which deletes the whole home, takes it too.

The window opens on the entries of the vault. The list on the left has a search (names, usernames,
websites and the other fields that are not secret), a kind filter with the count of each kind and of the
pinned entries, and the + button, whose menu offers the four kinds: Key, Card, Note and Environment. The service keeps
its eight stored kinds; the window shows each one as one of the four (login, key and API key are a Key; document,
note and custom are a Note). All four share one form: a name, the rows of the kind and, under them, chips that add the rest
(a Key: username, website, 2FA key, apps, file, note, other; a card: bank, PIN, file, note, other; a note: file, other;
an environment: value). A Key becomes a login when it has a username or a website, an API key when it only has apps, and a
note that gains a file becomes a document, with nothing to choose. An open entry shows its fields hidden: a secret field shows dots until the person
reveals it, a login's one-time code counts down its 30 seconds, and every value can be copied. Edit, Delete (with
Undo for as long as the toast is up) and Pin (a star) work on every kind, and a right click on a row opens a menu with Open (a Key with a website), Edit, Pin and Delete; a Key's form has a password
generator (length, symbols, numbers, uppercase). The three dots in the title bar open the menu: the password generator (it copies
a password the same protected way as a row, and clears it after 30 seconds), Sync, Import, Settings, Updates (checks for an update
and answers in its own row) and Lock. While a downloaded update waits, the three dots carry a dot and the menu starts with Update;
the tips can be shown again from the settings. Import (also in the settings and on the
empty list) takes the file of another manager or browser: source and file, a summary, each conflict side by side, and the result
(formats in `docs/import-formats.md`). The settings are the idle lock (1, 5, 15, 30 minutes, 1 and 4 hours), lock when the last app
closes, Windows Hello (turned on with the master password, off with one press), language and theme; each is
saved through `PUT /v1/settings` when it is chosen and applied at once. The first-open tips show once, and their
dismissal is kept in `<home>/app/tour.json`. Closing the window while the recovery key is on screen and was
neither saved nor printed asks first.

Values stay in the main process. A list or an open entry reaches the window with the fields that are not
secret and nothing else (a secret field says only whether it holds a value, and the note and the one-time code
key are never sent); revealing or copying fetches the entry from the service again, for that one value.
Copying puts the value on the clipboard and clears it 30 seconds later, only if the clipboard still holds
that value (and at once on quit). One-time codes (RFC 6238, SHA-1, 30 seconds, 6 digits) are made in the main
process from the entry's key, a base32 secret or an `otpauth://totp` address, and only the current code
and its seconds reach the window. Saving sends the version the window saw; an entry that changed meanwhile
answers a conflict instead of being overwritten, and a secret the form never held is put back by the main
process, not sent by the window. A Key, a card, a note and an environment take files (up to 20 MiB each) from a picker or by dropping
them on the form, list them with name and size, saves each back to disk and removes them; the bytes travel to the service
in encrypted 32 KiB chunks and never reach the window. Deleting an entry that has files asks first and cannot
be undone.

An agent asks for an entry with `vault ask <kind> <name> [--field <label>]... [--file <label>]...`, for every
kind but SSH and signing keys, and the person fills the request card: typed values and, for each file label, a
file chosen in the system dialog. Only an API key and an environment hand their typed values back; the other
kinds answer that the entry was saved, with its labels. A request with a file, and a request of another kind,
can only be saved. A file never reaches the agent, and neither does its name, size or path.
One entry holds up to 50 files, and they can add up to 80 MB.

The main process alone talks to the service. The window is a frameless 920 by 640
page served from `app://vault/` (no other address loads) under a strict
Content-Security-Policy, with context isolation and the sandbox on, and it reaches the
main process only through the frozen object of `src/preload`: one function per
operation, each checked key by key before it runs. Passwords and recovery keys cross it
only when a person types or reveals them and are never logged. Language and theme
follow the settings (`system` follows the operating system). The screens are in
`src/renderer`, in plain TypeScript and DOM; the colours, sizes and type are the
board's, and the fonts (Inter, Space Grotesk and JetBrains Mono, all OFL) are served
from the app.

`npm test` covers the window's pure parts (what the bridge accepts, the entries without their secrets, the
one-time codes against the RFC 6238 vectors, the clipboard rule, the generator, the settings, the tips) and its
link to a real service. The whole
app, window included, is driven by an Electron check that needs a built app and an
Electron folder. It uses a temporary home, a stand-in for Windows Hello and in-memory stand-ins for the
clipboard and the browser (the main process takes a test-only `clipboardMs` option so that the 30 seconds need
not be waited out; the app never sets it), adds an entry of every kind through the window and goes through the
list, the entries, the menu, the settings, the tips and the close warning, and writes a screenshot of each
screen in the dark and the light theme to `build/screens`:

```
$env:ELECTRON_OVERRIDE_DIST_PATH = "<Electron 44.5.1 folder>"
& "$env:ELECTRON_OVERRIDE_DIST_PATH\electron.exe" packages\app\test\smoke.cjs
```

## In the browser

The Vault extension (Edge, Chrome, Opera, Brave, Vivaldi and Chromium) talks to Vault through native
messaging: the browser starts `vault browser-host`, which answers one request per message and ends when
the extension closes the port. `vault install` and `vault dev-install` register it, and `vault uninstall`
takes the registration away: a launcher and the manifest `com.txmska.vault.json` in `<home>/bin`, named on
Windows by a key under `HKCU` for Edge, Chrome (which Opera, Brave and Vivaldi read) and Chromium, and on
Linux by a copy of the manifest in each browser's own folder. With a custom `VAULT_HOME` nothing is written
outside the home. A registration that fails is said in one line and does not stop the installation.

**What it answers, and to whom.** It answers only the extension ids listed in
`packages/cli/src/browser-ids.ts`; any other caller ends it at once. It is the app `browser-<name>`: until
the person allows that browser it says only whether Vault is there, and asks for permission when told to.
Allowed, it gives the list of website logins (names, usernames and addresses, no secret), and for one login
its username, password or one-time code; it saves and changes logins, locks Vault and asks for an unlock.
It gives nothing else of the vault, never the 2FA key, and it holds no key, writes nothing but a mark of its
process in `<home>/run/hosts` and logs nothing of a request. A copied value is held by a second short
process, which clears the clipboard after 30 seconds.

A login shows on every page of its site, whatever the path: the same host (with or without `www.`) and hosts
under it fill in one press. Another host of the same owner is listed and asks before filling, and so is any
other site. A login saved for `https` is never filled on an `http` page without that warning, except on this
device (`localhost`). A login saved from the browser keeps the page's address without its path.

**The extension.** `packages/extension` is a Manifest V3 extension for Chrome, Edge and the browsers built on
Chromium, version 120 or later. `node packages/extension/scripts/build.mjs` writes it to `build/extension`, which
a browser loads unpacked, and zips it there. It draws a keyhole in the fields of a sign-in, lists the logins of the
site under the field in a page of its own that the site cannot read, fills only when a row is pressed or chosen with
the keyboard, never sends a form, and offers to save or update a login after one is sent. It asks for two
permissions, `nativeMessaging` and `storage`, and for `privacy` only when the person turns off the browser's own
saving of passwords. It stores the sites where it is paused or never saves and the generator's options, nothing
else. Its units run with `node packages/extension/test/run.mjs`. With `VAULT_BROWSER` naming a browser,
`node packages/extension/test/browser.mjs` drives it headless against a throwaway Vault (at another screen scale with
`VAULT_BROWSER_SCALE`), and
`node packages/extension/test/walk.mjs` captures every screen.

**The boundary.** Any program that runs as the same Windows or Linux user can start the host and speak to it,
exactly as it can read the tokens of other apps today. What protects the vault is the person's permission for
that browser, the lock, and that Vault gives a browser website logins and nothing else. Revoking the browser
in Apps ends its access at once.

## CLI

```
vault create --kit <file.txt>
vault unlock [--terminal]
vault recover --kit <file.txt>
vault lock
vault status
vault apps
vault apps allow <id>
vault apps revoke <id>
vault keys
vault settings
vault settings set <key> <value>
vault password change
vault run --project <name> -- <command> [args...]
vault approve [--terminal]
vault get <entry-id> [field-id] [--reveal]
vault import <file> [--from 1password|bitwarden|chrome|edge|firefox|apple|keepass|csv]
vault export <file>
vault restore <file>
```

`vault keys` lists the API keys and the logins shared with apps, by name and apps, never their values.

Creation generates a recovery key. It is returned once to the requesting
app and written by the CLI into the chosen plain-text recovery kit. The
CLI never prints it. Keep the kit offline and private: it can replace the
master password. Recovery preserves the data key and entries, changes the
master password, rotates the recovery key and invalidates Hello setup.
Existing output files are not overwritten.

`run` requires stdin to be a terminal and explicit confirmation before value
access. `get` prints a field value only with `--reveal` and the same terminal
confirmation; the default field is `password`. Without that flag it prints
instructions without reading values.
Refusal or cancellation occurs before connecting or fetching values. These
checks prevent unattended CLI use; the same-user bootstrap limitation above
still applies to direct clients.

`run` loads only the named project's variables and spawns the command with
an argument array and `shell: false`. Vault prints neither the variables
nor the command arguments. The child controls its own output, so choose
commands that do not print their environment. Windows `.cmd` and `.bat`
files need an explicitly chosen interpreter. Vault does not insert one.

Imports read only the file named by the person, capped at 8 MiB, as UTF-8.
The strict CSV reader handles quoting, escaped quotes, CRLF and multiline
cells. Chrome, Edge and Firefox CSV, Bitwarden unencrypted JSON and CSV,
1Password CSV, KeePass and KeePassXC CSV, and KeePass 2.x XML become logins. The
XML reader is dependency-free, capped at 8 MiB, 64 levels and 200000 elements,
with no DTD or external entity support. It reads current entries in nested
groups and ignores history and attachments. Protected ciphertext values are
refused. 1PUX and KDBX are not supported. Duplicate
website and username pairs are skipped and counted. Non-login Bitwarden
items are counted as skipped. Bitwarden JSON with several URIs creates a
login for each URI. Import does not copy attachments, passkeys or arbitrary
custom fields from other managers. Export schemas and links are recorded
in `docs/import-formats.md`; no manager's code is included.

`export` makes an encrypted backup with a separate password supplied at a
hidden prompt. `restore` opens it into the currently unlocked vault,
reseals entries and attachment chunks with its data key, and skips
duplicates. Backup payloads are capped at 6 MiB, with an 8 MiB file limit.
The backup password has the same 15 to 128 character requirement as the
master password.

## Sync between computers

Local defaults to the Vault home. Use `vault local status` to see the selected
folder and its state, `vault local change <folder>` to select an existing
directory by absolute path, and `vault local default` to return home.
`vault local join <folder> [--recovery]` joins an existing vault on a computer
that has no vault. `vault sync setup <folder>` and `vault sync join <folder>`
are aliases for the Local commands.

Vault keeps the live encrypted store in its private home. It writes and reads
back a complete checkpoint before switching folders. After the switch it removes
this computer's writer files from the previous folder, unless Cosmic sync is on and
another computer also writes there: then they stay, so that a computer that was off
still receives the last edits. It preserves other writers,
unrelated files, and datasets known to have been shared. A failed cleanup can be
retried with `vault local retry`. An interrupted copy can leave encrypted staging
files in the destination. Cloud providers may retain encrypted history.

If the selected folder goes offline or disappears, edits stay in the private
store. Vault publishes them when the same folder returns. Use `vault local retry`
to check again. If a different folder appears at the same path, Vault pauses
publication. Losing the private disk before pending changes reach another copy
can still lose those changes.

The chosen folder holds encrypted entries, attachments and retained conflicts,
protected by your master password. Under `Vault Sync/<datasetId>`, each computer
writes immutable packages in its own writer directory. A join needs the master
password or recovery key and a complete authenticated checkpoint. A shared folder
can take time to receive all files. `vault sync conflicts` shows retained revisions
that can be restored or dismissed while the vault is unlocked.

Quantum sync carries the same packages through a Cosmic account that has
the `vault:sync` capability: `vault sync signin` opens the Cosmic sign-in
page in the browser, then `vault sync setup --quantum` or
`vault sync join --quantum` (or Settings, Sync in the app; on a new computer, choose
**Use Cosmic** on the welcome screen). Cosmic sync works with the default Local folder
or an external one, and both receive the same packages. A Cosmic session
can remain signed in with sync off. Disconnecting can also remove this
computer's own Cosmic writer objects and sign out. Cosmic keeps its dataset
record and other writers' objects. `vault sync status` shows the account and
storage, `vault sync leave` disconnects sync, and `vault sync signout` ends the
session. The addresses default
to https://quantum.txmska.com and https://cosmic.txmska.com;
`VAULT_QUANTUM_API` and `VAULT_QUANTUM_SITE` override them for local tests.

## Publishing the website

Approval from the phone needs the web app and its relay at vault.txmska.com. `npm run site` makes
them from nothing: `build/site/` holds `remote/web` at its root and the relay in `api/`, and
`build/release-site/vault-site-<version>.zip` holds the same files at the zip's root.

- Give it a website of its own. Its folder must not sit inside another site's public folder: the
  relay keeps its data in the folder above the site's root.
- The server needs PHP 8.1 or later.
- Put no CDN or proxy in front of it, unless the server itself gives PHP the visitor's address in
  `REMOTE_ADDR`. The relay counts opened slots by that address and trusts no header, so behind a
  proxy every person would share the limit of 20 an hour. To check, start a pairing from two
  networks: the `rate` folder of the relay's data must hold two files.
- Upload the contents of `build/site`, hidden files included.
- Then test the relay that was uploaded. In PowerShell:
  `$env:VAULT_RELAY_URL = "https://vault.txmska.com"; node --test remote/relay/relay.test.mjs`.
  It opens fewer than 20 slots, the hourly limit of one address, and closes every one; the cases
  that need the mock are skipped.

## Code signing policy

Releases are unsigned, and the release notes say so. The SignPath Foundation declined the
free signing application, and signing stays disabled for the Beta. The release workflow keeps
its signing jobs behind the `SIGNPATH_ENABLED` variable should signing be enabled later.

- Authors, reviewers and approvers: TXMSKA.
- Every signing request is approved by hand.
- Only releases built by the release workflow from a tag on the default branch, on a
  GitHub-hosted runner, are submitted; the policy is in
  `.signpath/policies/vault/release-signing.yml`.

## Privacy

Vault does not transfer any information to other networked systems unless the person asks for it.
Folder sync writes encrypted packages only to the folder the person chooses. Quantum sync, which
the person turns on by signing in to a Cosmic account, sends the same encrypted packages to
quantum.txmska.com: Quantum stores only ciphertext and never receives the master password, the
recovery key or the vault's data key. Update checks read the releases of TXMSKA/Vault on GitHub
and send nothing but the request for them.

## Checks and limits

Tests use synthetic values and temporary `VAULT_HOME` folders, remove them
afterward, and suppress assertion details that could show values. They fail
if a default data root is used. A preloaded filesystem guard also rejects
explicit access beneath the machine's default Cosmic directories, including
in workers and detached test processes. Tests cover the core regressions,
concurrent file writes, actual detached client
startup, request and grant checks, kind and origin filtering, shared
unlock, idle and presence locks, recovery, every import format, encrypted
backup restoration including chunks, confirmed terminal value access,
argument-array environment runs, 4096-entry boundaries and idle shutdown
through an injected clock, the settings, the prompt queue with its limits and long polls, the
start of the app (a small fake program), and the CLI's unlock prompts. Windows tests round-trip synthetic bytes through
the helper's DPAPI without triggering an interactive Hello prompt, ask the real helper
whether Hello is available, apply and check a real ACL on a temporary folder, and
refuse malformed helper requests. The runner tests use a stand-in that answers with
bad output or never answers, and a test fails if any file under `packages/*/src` names
a shell.
The DPAPI round-trip test is mandatory on Windows; an OS refusal fails the
suite after the other regressions run. This sandbox currently denies that
operation, so a successful round trip still needs an unrestricted Windows run.

Every route declares its access and allowed body and query fields. The
service caps ordinary bodies at 256 KiB, import and restore bodies at
12 MiB, connections at 64, and queued requests at 20. Rates are 240 requests
per app per minute, 30 registrations per minute, and 600 local requests
per minute. Failed unlocks also use the core's growing delay. Rate state
is process-local. Errors return a stable code and request ID. Logs contain
redacted scalar security events and never request bodies or entry values.

Windows Hello uses task 001's desktop verifier, now inside the helper, with the
caller's HWND and a service-owned DPAPI wrapper for the current user. `hello.enable` needs
the master password; `hello.unlock` requires verification before unwrapping.
Interactive Hello verification needs a person and a real host window.
Automated tests never trigger its prompt. Background-process verification with
a real host window remains to be tested by a person; master-password unlock is
the tested interactive path.

The managed Windows sandbox refuses the ACL change. Production fails closed if
private ACLs cannot be applied. A test-only fixture answers the helper's
`protect-folder` and `check-file` verbs solely inside synthetic service scratch
folders, and is explicitly preloaded by tests; the real ACL test uses another
temporary folder and needs an unrestricted Windows run. Hello consent, which needs
a person, and `user-path-add` and `user-path-remove`, which edit the real user Path, are
never called by tests: install and uninstall tests set `VAULT_HOME`, which leaves the
Path alone, and the helper tests send those verbs only requests it refuses before
opening the registry.
POSIX permissions are exercised by the Linux job of `check.yml`.

## Not here

Host interfaces, startup with the computer and Nebula's migration are later tasks. Hosts own clipboard
policy and their UI. There is no backup scheduler. Log retention and alerts
have not been decided. The final joint security audit with Lyra remains a
separate audit; the task's relevant safeguards are covered here by tests.
