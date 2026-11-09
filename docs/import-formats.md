# Import formats

Checked against public documentation on 2026-11-03. The importer is written
here; no password manager code was copied. Text files are UTF-8, capped at
8 MiB; archives at 320 MiB. A file can hold at most 10000 entries; Vault stores
4096 in all, so an import that would pass that is refused whole, before
anything is written.

Vault reads the chosen file where it is and nothing else: it is never uploaded,
copied or logged. The app and the command line name the file to the service
(an absolute path to a regular file, never a link), and only an app that
manages Vault may do so. The older `POST /v1/import` route still takes a text
file in the request; it keeps Vault's entry wherever one matches.

## What each source gives

| Source | File | Comes across | Public documentation |
| --- | --- | --- | --- |
| 1Password | `.1pux` | Logins (every URL, one-time code, notes, extra fields, tags, favourite), cards, secure notes, passwords, documents, software licences as keys, every other category as a custom entry with its fields; attachments from the `files` folder | [1PUX format](https://support.1password.com/1pux-format/) |
| 1Password | CSV | Title, website, username, password, one-time password, favourite, tags, notes; only Login and Password items | [Export from 1Password](https://support.1password.com/export/) |
| Bitwarden | JSON (unencrypted) | Logins (every URI, TOTP, custom fields, folder, favourite), secure notes, cards, identities as custom entries, SSH keys as keys | [Export your data](https://bitwarden.com/help/export-your-data/), [formats](https://bitwarden.com/help/condition-bitwarden-import/) |
| Bitwarden | `.zip` with attachments | The JSON above and the files beside it (see "Not confirmed") | [Export your data](https://bitwarden.com/help/export-your-data/) |
| Bitwarden | CSV | Logins and secure notes; folder, favourite, custom fields, several URIs on separate lines | [Custom file formats](https://bitwarden.com/help/condition-bitwarden-import/) |
| Chrome, Edge | CSV | `url`, `username`, `password`; `name` and `note` when present | [Google](https://support.google.com/chrome/answer/13068232?hl=en), [Microsoft](https://support.microsoft.com/en-us/edge/export-passwords-in-microsoft-edge) |
| Firefox | CSV | `url`, `username`, `password`; browser metadata is not kept | [Mozilla](https://support.mozilla.org/en-US/kb/export-login-data-firefox) |
| Apple Passwords, iCloud Keychain | CSV | `Title`, `URL`, `Username`, `Password`, `Notes`, `OTPAuth` | not found in public documentation (see "Not confirmed") |
| KeePass 2 | XML | Logins with groups as a folder, tags, custom strings, `otp` or `TimeOtp-Secret-Base32`; the recycle bin is listed, not imported | [KeePass export](https://keepass.info/help/base/importexport.html) |
| KeePass, KeePassXC | CSV | `Account`, `Login Name`, `Password`, `Web Site`, `Comments`; or `Group`, `Title`, `Username`, `Password`, `URL`, `Notes`, `TOTP` | [KeePass](https://keepass.info/help/kb/imp_csv.html), [KeePassXC](https://keepassxc.org/docs/KeePassXC_UserGuide) |
| Other | CSV | Columns recognised by common names; otherwise the person matches title, website, username, password, notes and one-time code | |

With the source left on "detect", the file says what it is: a `.1pux` by
`export.data`, a Bitwarden `.zip` by its JSON, JSON by `items`, XML by its
root, a CSV by the columns only one product writes. A source named by the
person that does not match the file is refused as the wrong format. Column
names are case-insensitive and ignore spaces, underscores and hyphens.

## Where things go

A login's first website is its `website`; the others are fields beside it
(`website-2`, ...). Folders, tags and 1Password vaults (when there are several)
are fields named `folder` and `tags`. Favourites stay favourites. Hidden
values (passwords, PINs, concealed and hidden custom fields) stay hidden.
Attachments up to 20 MiB are stored encrypted on the entry that carried them.

A column or field of the file that Vault has no slot for (extra CSV columns,
Firefox `httpRealm`, `guid` and timestamps, KeePassXC `Icon` and dates, a
Bitwarden `reprompt` and URI match rules, the provider of a 1Password email)
stays on the entry as a field of its own; one whose name looks secret is hidden.

Listed by name and never dropped silently: items of a kind Vault does not keep,
deleted or archived-away items, passkeys, password history (with the item's
title), an attachment over 20 MiB, missing from the file, or with no room left in
Vault's store, a KeePass one-time code with settings Vault cannot run (SHA-256,
8 digits, another period: the settings stay as fields), and an entry that does
not fit Vault's limits. The command line and the app can show every name.

A CSV may be separated by commas, semicolons or tabs; the header line decides.
KeePass CSV is read with its `\"` and `\` escapes. KeePass XML attachments
come across, compressed or not. A file with more entries than Vault holds
(4,096) is refused whole, with its entry count and the limit in the message.

## Matching what Vault already has

Entries identical in kind, favourite and every field (hidden or not) are
skipped and counted as already in Vault. Two entries of the file with the same
website and username but different contents are a conflict too. A login with the same website and username as one in Vault (other
kinds: the same kind and title) that differs is a conflict: the person sees both
sides, passwords hidden until asked for, and keeps both, keeps Vault's or uses
the imported one, for each conflict or for all the rest. "Use the imported
one" keeps the entry's id, favourite, recovery codes and attachments. The
command line keeps Vault's entry and prints what was not imported.

## Safety

Archives refuse names that leave the archive (`..`, absolute paths, drive
letters, backslashes, control characters, duplicates), encrypted entries,
Zip64 and methods other than stored and deflate; they cap entries at 20000 and
the unpacked size at 640 MiB, check each entry's size and CRC when it is read,
and read an attachment only when it is written. XML has no entities, DTDs or
namespaces and caps depth, elements and text. CSV quoting is strict: unclosed
quotes, text after a quote, duplicate headers, wrong row widths and invalid
UTF-8 are refused. Encrypted Bitwarden exports are refused with a message that
asks for an unencrypted export. The file is checked again when the import is
written, and an import whose file changed in between is refused.

## Not confirmed

These layouts could not be confirmed from public documentation and are
implemented from the product's behaviour as known; a real export should be
tried before relying on them.

- 1Password: the 1PUX page documents the archive, `export.attributes`, the
  `files` folder (names begin with the document id) and the item keys, but not
  the category codes, the field value types (`concealed`, `totp`, `monthYear`,
  `address`, `file`, ...) or the field ids of cards. Those follow the exports
  seen in the wild. The attachment name is read as `files/<documentId>___<name>`.
- Bitwarden: the documentation does not give the `.zip` export's inner layout.
  Attachments are read from `attachments/<item id>/<file name>` or, in the
  current exporter, `attachments/<item name>/<file name>` (matched only when no
  other item has that name); item `attachments` metadata in `data.json` is used
  when present. A file that matches no item is listed by name. The SSH key item
  type (5) and the `fields[].type` numbers other than 0 are not documented.
- Apple Passwords, Chrome, Edge, Firefox, KeePass and 1Password CSV header
  rows are not printed in the public pages read; they follow the files these
  products write.
- The KeePass recycle bin, tags and `otp` strings, and the Bitwarden CSV
  `fields` column ("name: value" per line) are not in the pages read either.
