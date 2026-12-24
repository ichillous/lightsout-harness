#!/usr/bin/env bash
# lightsout-harness: one-line setup for macOS and Linux.
#
#   curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.sh | bash -s -- --full
#
# It makes sure Node.js and Git are here (npx needs Node first), then hands over to
# `lightsout-harness setup`, which installs the rest, walks through the sign-ins and sets up your repo.
# Safe to run again: anything already installed is skipped.
#
# Options (passed on to setup): --full  --dry-run  --no-sign-in  --no-init
# Environment: LIGHTSOUT_PACKAGE  package spec to run (default: github:ichillous/lightsout-harness)
#              LIGHTSOUT_LOCAL    path to a local checkout to run instead (for testing)
set -euo pipefail

DRY=0
for a in "$@"; do [ "$a" = "--dry-run" ] && DRY=1; done
[ "${LIGHTSOUT_DRY_RUN:-0}" = "1" ] && DRY=1 && set -- "$@" --dry-run

NODE_MAJOR=22
NODE_DIR="$HOME/.lightsout/node"
MARK_START="# >>> lightsout-harness >>>"
MARK_END="# <<< lightsout-harness <<<"

say() { printf '\n==> %s\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() { printf '\nSetup stopped: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
run() {
  if [ "$DRY" = "1" ]; then note "would run: $*"; else eval "$*"; fi
}

# A real keyboard is attached (not true when an app like Claude runs this for you).
tty_ok() { [ -t 1 ] && (exec </dev/tty) 2>/dev/null; }

node_ok() {
  have node && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>18||(a===18&&b>=17)?0:1)' 2>/dev/null
}

OS="$(uname -s)"
ARCH="$(uname -m)"
case "$OS" in
  Darwin) KIND=mac; NODE_OS=darwin ;;
  Linux) KIND=linux; NODE_OS=linux ;;
  *) die "this script is for Mac and Linux. On Windows, open PowerShell and run: irm https://raw.githubusercontent.com/ichillous/lightsout-harness/main/install.ps1 | iex" ;;
esac
case "$ARCH" in
  x86_64 | amd64) NODE_ARCH=x64 ;;
  arm64 | aarch64) NODE_ARCH=arm64 ;;
  *) die "this computer's processor ($ARCH) isn't supported." ;;
esac

say "lightsout-harness setup for $([ "$KIND" = mac ] && echo macOS || echo Linux) ($ARCH)"
[ "$DRY" = "1" ] && note "Dry run: nothing is installed."

# Homebrew lives here on Apple Silicon and Intel Macs.
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  if [ -x "$b" ] && ! have brew; then eval "$("$b" shellenv)"; fi
done
export PATH="$NODE_DIR/bin:$HOME/.local/bin:$PATH"

save_path() {
  # Adds our folders to the shell start files so new terminals find node, claude and friends.
  local files
  if [ "$KIND" = mac ]; then files="$HOME/.zshrc $HOME/.bash_profile"; else files="$HOME/.bashrc $HOME/.profile"; fi
  for f in $files; do
    if [ ! -f "$f" ]; then
      case "$f" in */.zshrc | */.profile) : ;; *) continue ;; esac
    fi
    [ "$DRY" = "1" ] && { note "would add $NODE_DIR/bin and ~/.local/bin to $f"; continue; }
    touch "$f"
    local tmp
    tmp="$(mktemp)"
    awk -v s="$MARK_START" -v e="$MARK_END" '$0==s{skip=1;next} $0==e{skip=0;next} !skip' "$f" >"$tmp"
    # Drop trailing blank lines, then add exactly one, so re-runs don't grow the file.
    awk 'NF{for(;b>0;b--)print "";print;next}{b++}' "$tmp" >"$tmp.trim" && mv "$tmp.trim" "$tmp"
    if [ -s "$tmp" ]; then echo >>"$tmp"; fi
    {
      cat "$tmp"
      # shellcheck disable=SC2016  # $PATH is meant to stay literal in the start file
      printf '%s\nexport PATH="%s:$PATH"\nexport PATH="%s:$PATH"\n%s\n' "$MARK_START" "$HOME/.local/bin" "$NODE_DIR/bin" "$MARK_END"
    } >"$f"
    rm -f "$tmp"
  done
}

install_node_tarball() {
  # Official Node.js build, checked against its published checksum. Goes in your home folder: no password needed.
  local base="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
  local sums file tmp
  sums="$(curl -fsSL "$base/SHASUMS256.txt")" || die "couldn't reach nodejs.org. Check the internet connection and try again."
  file="$(printf '%s\n' "$sums" | awk -v want="-${NODE_OS}-${NODE_ARCH}.tar.gz" 'index($2, want) && $2 ~ /^node-v/ {print $2; exit}')"
  [ -n "$file" ] || die "no Node.js download for ${NODE_OS}-${NODE_ARCH}."
  note "Downloading $file"
  if [ "$DRY" = "1" ]; then note "would install it to $NODE_DIR"; return; fi
  tmp="$(mktemp -d)"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  local want got
  want="$(printf '%s\n' "$sums" | awk -v f="$file" '$2==f {print $1}')"
  if have sha256sum; then got="$(sha256sum "$tmp/$file" | awk '{print $1}')"; else got="$(shasum -a 256 "$tmp/$file" | awk '{print $1}')"; fi
  [ "$want" = "$got" ] || die "the Node.js download didn't match its checksum. Try again."
  rm -rf "$NODE_DIR"
  mkdir -p "$NODE_DIR"
  tar -xzf "$tmp/$file" -C "$NODE_DIR" --strip-components=1
  rm -rf "$tmp"
}

linux_install() {
  # Installs system packages (git) with whatever package manager this Linux has.
  local sudo=""
  [ "$(id -u)" -ne 0 ] && sudo="sudo "
  if [ -n "$sudo" ] && ! sudo -n true 2>/dev/null && ! tty_ok; then
    die "installing $* needs your password, and nobody can type it here. Open a terminal and run: ${sudo}apt-get install -y $* (or your Linux's package manager), then run this again."
  fi
  if have apt-get; then run "${sudo}apt-get update -qq && ${sudo}apt-get install -y $*"
  elif have dnf; then run "${sudo}dnf install -y $*"
  elif have pacman; then run "${sudo}pacman -S --noconfirm --needed $*"
  elif have zypper; then run "${sudo}zypper --non-interactive install $*"
  elif have apk; then run "${sudo}apk add $*"
  else die "couldn't find a package manager to install $*. Install it yourself, then run this again."
  fi
}

# 1. On a Mac with a keyboard attached, get Homebrew: it installs everything else in one place.
if [ "$KIND" = mac ] && ! have brew && tty_ok; then
  say "Installing Homebrew (the Mac's app installer). It asks for your Mac password once: type it and press Return. Nothing shows while you type, that's normal."
  if [ "$DRY" = "1" ]; then note "would install Homebrew"; else
    /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" </dev/tty
    for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)" && break; done
  fi
fi

# 2. Git.
if have git && git --version >/dev/null 2>&1; then
  note "Git: already installed."
else
  say "Installing Git (keeps every version of your code)."
  if [ "$KIND" = mac ]; then
    if have brew; then run "brew install git"
    else
      run "xcode-select --install || true"
      die "a window opened asking to install Apple's command line tools (that's where Git comes from on a Mac). Click Install, wait for it to finish, then run this same command again."
    fi
  else
    linux_install git
  fi
fi

# 3. Node.js (npx needs it).
if node_ok; then
  note "Node.js $(node --version): already installed."
else
  say "Installing Node.js $NODE_MAJOR (runs the setup)."
  if [ "$KIND" = mac ] && have brew; then run "brew install node"
  else install_node_tarball
  fi
fi
save_path
hash -r 2>/dev/null || true
if [ "$DRY" != "1" ]; then node_ok || die "Node.js didn't install. Open a new terminal and run this again."; fi

# 4. Hand over to `lightsout-harness setup`.
if [ -n "${LIGHTSOUT_LOCAL:-}" ]; then
  CMD=(node "$LIGHTSOUT_LOCAL/cli/lightsout-harness.js" setup "$@")
else
  # Straight from the GitHub repo, never "whatever has this name on npm".
  PKG="${LIGHTSOUT_PACKAGE:-github:ichillous/lightsout-harness}"
  CMD=(npx -y "$PKG" setup "$@")
fi

say "Running: ${CMD[*]}"
if [ "$DRY" = "1" ] && ! node_ok; then note "would run it once Node.js is installed"; exit 0; fi
if tty_ok; then exec "${CMD[@]}" </dev/tty; else exec "${CMD[@]}"; fi
