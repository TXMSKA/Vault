#!/bin/sh
# Installs the Vault command line for the current user on 64-bit x86 Linux with glibc.
#   curl -fsSL https://github.com/TXMSKA/Vault/releases/latest/download/install.sh | sh
# For one version: curl -fsSL <the same address> | sh -s -- 0.1.0, or set VAULT_VERSION=0.1.0 in the environment of sh.
# It downloads vault-linux-x64.tar.gz and SHA256SUMS.txt from the GitHub release, stops when the archive does not match its sum, unpacks it
# into ${XDG_DATA_HOME:-$HOME/.local/share}/vault-app and runs `vault install` from there. It never asks for or handles a password:
# the vault is created afterwards, in the person's own terminal, with `vault create`.

# The whole script is one function called on its last line, between braces, so a download that is cut short runs nothing.
vault_install() {
  set -eu
  # Nobody else may write to what is installed, whatever the person's umask.
  umask go-w
  vault_work=
  vault_lock=
  vault_unpacked=
  vault_swapping=
  vault_registered=
  vault_fail() { printf '%s\n' "$*" >&2; exit 1; }
  # Runs at every end. An update that did not finish, failed or interrupted, puts the old copy and its command back.
  vault_cleanup() {
    trap '' HUP INT TERM
    set +e
    if [ -n "$vault_swapping" ]; then
      if [ -d "$vault_previous" ]; then
        if [ -d "$vault_destination" ]; then mv "$vault_destination" "$vault_unpacked"; fi
        if [ ! -e "$vault_destination" ]; then mv "$vault_previous" "$vault_destination"; fi
      fi
      if [ -d "$vault_previous" ]; then
        printf '%s\n' "The Vault that was installed is in $vault_previous. Run this again to put it back." >&2
      elif [ -z "$vault_registered" ] || "$vault_destination/node" "$vault_destination/$vault_cli" install </dev/null >/dev/null; then
        printf '%s\n' 'The Vault that was installed is back as it was.' >&2
      else
        printf '%s\n' "The Vault that was installed is back in $vault_destination, without its command. Run this again to finish." >&2
      fi
    fi
    if [ -n "$vault_unpacked" ]; then rm -rf "$vault_unpacked"; fi
    if [ -n "$vault_lock" ]; then rm -rf "$vault_lock"; fi
    if [ -n "$vault_work" ]; then rm -rf "$vault_work"; fi
  }

  [ "$(uname -s)" = Linux ] || vault_fail 'This script installs Vault on Linux only. On Windows, use install.ps1.'
  case $(uname -m) in
    x86_64 | amd64) ;;
    *) vault_fail 'Vault installs on 64-bit x86 Linux only.' ;;
  esac
  if ! { getconf GNU_LIBC_VERSION 2>/dev/null | grep -qi 'glibc' || ldd --version 2>&1 | grep -Eqi 'glibc|gnu libc'; }; then
    vault_fail 'Vault needs a Linux with glibc. Systems with musl, such as Alpine, are not supported.'
  fi
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ] && [ "${SUDO_USER:-}" != root ]; then
    vault_fail 'Run this without sudo: Vault installs for one person, in that home folder.'
  fi
  case ${HOME:-} in
    /*) ;;
    *) vault_fail 'HOME is not set to a folder.' ;;
  esac

  [ $# -le 1 ] || vault_fail 'Give one version at most, such as 0.1.0.'
  vault_version=${1:-${VAULT_VERSION:-}}
  if [ -n "$vault_version" ]; then
    case $vault_version in
      *[!0-9A-Za-z.-]*) vault_fail "That is not a version such as 0.1.0." ;;
    esac
    printf '%s\n' "$vault_version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$' || vault_fail "'$vault_version' is not a version such as 0.1.0."
  fi

  vault_releases=https://github.com/TXMSKA/Vault/releases
  vault_protocol=https
  # For the test of this script: a server on this computer stands in for the releases. No other address is accepted.
  if [ -n "${VAULT_INSTALL_FIXTURE:-}" ]; then
    vault_port=${VAULT_INSTALL_FIXTURE#http://127.0.0.1:}
    [ "$vault_port" != "$VAULT_INSTALL_FIXTURE" ] || vault_fail 'VAULT_INSTALL_FIXTURE is for tests: http://127.0.0.1:<port> only.'
    case $vault_port in
      '' | *[!0-9]*) vault_fail 'VAULT_INSTALL_FIXTURE is for tests: http://127.0.0.1:<port> only.' ;;
    esac
    vault_releases=$VAULT_INSTALL_FIXTURE
    vault_protocol=http
  fi
  if [ -n "$vault_version" ]; then
    vault_source=$vault_releases/download/v$vault_version
  else
    vault_source=$vault_releases/latest/download
  fi

  command -v tar >/dev/null 2>&1 || vault_fail 'This script needs tar.'
  command -v sha256sum >/dev/null 2>&1 || vault_fail 'This script needs sha256sum.'
  if command -v curl >/dev/null 2>&1; then
    vault_fetch() {
      if [ "$vault_protocol" = https ]; then
        curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --tlsv1.2 -o "$2" "$1" </dev/null
      else
        curl -q --fail --silent --show-error --location --noproxy 127.0.0.1 --proto '=http' --proto-redir '=http' -o "$2" "$1" </dev/null
      fi
    }
  elif command -v wget >/dev/null 2>&1; then
    # wget has no option that keeps a redirect on https (--https-only is for recursive downloads), so each one is read and checked here.
    vault_wget() {
      if [ "$vault_protocol" = https ]; then
        LC_ALL=C wget --no-config --quiet --server-response --max-redirect=0 -O "$2" "$1" </dev/null
      else
        LC_ALL=C wget --no-config --quiet --server-response --max-redirect=0 --no-proxy -O "$2" "$1" </dev/null
      fi
    }
    vault_fetch() {
      vault_address=$1
      for vault_hop in 1 2 3 4 5 6; do
        case $vault_address in
          "$vault_protocol"://*) ;;
          *)
            printf '%s\n' "The download was sent to an address that is not $vault_protocol." >&2
            return 1
            ;;
        esac
        vault_status=0
        vault_wget "$vault_address" "$2" 2>"$vault_work/answer" || vault_status=$?
        vault_address=$(sed -n 's/^[[:space:]]*[Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:[[:space:]]*\([^[:space:]]*\).*$/\1/p' "$vault_work/answer" | tail -n 1)
        if [ -z "$vault_address" ]; then
          # The answer's headers may hold a signed address, so only wget's own lines are shown.
          [ "$vault_status" = 0 ] || grep '^wget' "$vault_work/answer" >&2 || :
          return "$vault_status"
        fi
      done
      printf '%s\n' "The download was redirected too many times ($vault_hop)." >&2
      return 1
    }
  else
    vault_fail 'This script needs curl or wget.'
  fi

  vault_data=${XDG_DATA_HOME:-$HOME/.local/share}
  case $vault_data in
    /*) ;;
    *) vault_fail 'XDG_DATA_HOME is not a full path. Unset it or correct it and run this again.' ;;
  esac
  vault_destination=${vault_data%/}/vault-app
  vault_previous=$vault_destination.old
  vault_cli=lib/cli/src/main.js
  vault_home=${VAULT_HOME:-${vault_data%/}/Cosmic/apps/Vault}
  # The vault command is a small script that holds these paths between single quotes on one line.
  vault_newline='
'
  case $vault_destination$vault_home in
    *"'"* | *"$vault_newline"*) vault_fail "Vault cannot be installed in a folder with a single quote or a line break in its path. Nothing was changed." ;;
  esac
  # The program never goes inside the folder that holds the vault, nor around it.
  case $vault_destination/ in
    "${vault_home%/}"/*) vault_fail 'VAULT_HOME holds the folder Vault is installed in. Unset it and run this again.' ;;
  esac
  case ${vault_home%/}/ in
    "$vault_destination"/*) vault_fail 'VAULT_HOME is inside the folder Vault is installed in. Unset it and run this again.' ;;
  esac
  # Vault refuses to keep its data in a folder reached through a link, so that is said before anything changes.
  vault_existing=$vault_home
  while [ ! -e "$vault_existing" ] && [ ! -L "$vault_existing" ]; do vault_existing=$(dirname "$vault_existing"); done
  if [ "$(cd "$vault_existing" 2>/dev/null && pwd -L)" != "$(cd "$vault_existing" 2>/dev/null && pwd -P)" ] || [ ! -d "$vault_existing" ]; then
    vault_fail "$vault_existing is, or is reached through, a link. Vault keeps its data in a real folder only: set XDG_DATA_HOME to one and run this again. Nothing was changed."
  fi
  # A folder of that name that is not Vault, or a link, is left alone.
  if [ -L "$vault_destination" ]; then
    vault_fail "$vault_destination is a link. Nothing was changed."
  fi
  if [ -e "$vault_destination" ] && [ ! -f "$vault_destination/$vault_cli" ]; then
    vault_fail "$vault_destination exists and is not a copy of Vault. Nothing was changed."
  fi

  trap vault_cleanup EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  vault_work=$(mktemp -d "${TMPDIR:-/tmp}/vault-install.XXXXXXXXXX")
  printf '%s\n' "Downloading Vault from $vault_source"
  vault_fetch "$vault_source/SHA256SUMS.txt" "$vault_work/SHA256SUMS.txt" || vault_fail 'SHA256SUMS.txt could not be downloaded.'
  vault_fetch "$vault_source/vault-linux-x64.tar.gz" "$vault_work/vault-linux-x64.tar.gz" || vault_fail 'vault-linux-x64.tar.gz could not be downloaded.'

  vault_expected=$(sed -n 's/^\([0-9A-Fa-f]\{64\}\)[[:space:]]\{1,\}\*\{0,1\}vault-linux-x64\.tar\.gz[[:space:]]*$/\1/p' "$vault_work/SHA256SUMS.txt" | tail -n 1 | tr 'A-F' 'a-f')
  [ -n "$vault_expected" ] || vault_fail 'SHA256SUMS.txt has no sum for vault-linux-x64.tar.gz.'
  vault_actual=$(sha256sum "$vault_work/vault-linux-x64.tar.gz" | cut -d ' ' -f 1)
  [ "$vault_actual" = "$vault_expected" ] || vault_fail 'vault-linux-x64.tar.gz does not match its SHA-256 sum. Nothing was installed.'

  # One install at a time: making a folder either works or fails, so two runs cannot both have it.
  mkdir -p "$vault_data"
  if ! mkdir "$vault_destination.lock" 2>/dev/null; then
    [ -e "$vault_destination.lock" ] || vault_fail "$vault_data cannot be written to. Nothing was changed."
    vault_fail "Vault is being installed by another run. If there is none, delete $vault_destination.lock and run this again. Nothing was changed."
  fi
  vault_lock=$vault_destination.lock
  # A run that was killed halfway can leave the old copy aside and none in its place.
  if [ ! -e "$vault_destination" ] && [ -f "$vault_previous/$vault_cli" ]; then
    mv "$vault_previous" "$vault_destination"
    vault_registered=yes
  fi

  # The new copy is unpacked beside the old one first, so a failure here leaves the installed Vault as it was.
  vault_unpacked=$vault_destination.new
  rm -rf "$vault_unpacked"
  mkdir "$vault_unpacked"
  tar -xzf "$vault_work/vault-linux-x64.tar.gz" -C "$vault_unpacked" </dev/null || vault_fail 'The archive could not be unpacked. Nothing was installed.'
  [ -f "$vault_unpacked/$vault_cli" ] || vault_fail 'The archive does not hold Vault. Nothing was installed.'
  "$vault_unpacked/node" --version </dev/null >/dev/null || vault_fail 'The new copy does not run on this system. Nothing was installed.'

  # The installed Vault stops its service and takes its command away. It keeps the vault data. Until the new copy is installed the old one stays aside.
  if [ -d "$vault_destination" ]; then
    printf '%s\n' 'Replacing the installed Vault. The vault and its data stay as they are.'
    rm -rf "$vault_previous"
    if [ -f "$vault_home/install.json" ]; then vault_registered=yes; fi
    vault_swapping=yes
    if [ -x "$vault_destination/node" ]; then
      "$vault_destination/node" "$vault_destination/$vault_cli" uninstall </dev/null >/dev/null || vault_fail 'The installed Vault could not be stopped. Close what uses it and run this again.'
    fi
    mv "$vault_destination" "$vault_previous" || vault_fail 'The installed Vault could not be moved aside.'
  fi
  mv "$vault_unpacked" "$vault_destination" || vault_fail 'The new copy could not be moved into place.'
  "$vault_destination/node" "$vault_destination/$vault_cli" install </dev/null || vault_fail 'The new copy could not be installed.'
  vault_swapping=
  rm -rf "$vault_previous" || printf '%s\n' "The previous copy could not be deleted: $vault_previous" >&2

  printf '\n'
  if [ "$(readlink "$HOME/.local/bin/vault" 2>/dev/null)" = "${vault_home%/}/bin/vault" ]; then
    case :${PATH:-}: in
      *":$HOME/.local/bin:"*) ;;
      *)
        printf '%s\n' "$HOME/.local/bin is not on PATH. To use vault by name, add this line to the shell profile and open a new terminal:"
        printf '%s\n' '  export PATH="$HOME/.local/bin:$PATH"'
        ;;
    esac
  fi
  printf '%s\n' 'Next, in a new terminal: vault create --kit <file.txt>'
  printf '%s\n' 'It asks for a new master password there and saves your recovery kit in that file. Keep the kit offline.'
}
{ vault_install "$@"; }
