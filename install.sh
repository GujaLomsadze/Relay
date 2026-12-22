#!/bin/sh
# Relay installer: puts the app in ~/.relay/app and the `relay` command on your PATH.
# Run again to update.
set -eu

DIR="${RELAY_DIR:-$HOME/.relay/app}"
REPO="${RELAY_REPO:-https://github.com/GujaLomsadze/Relay.git}"

fail() { echo "relay: $*" >&2; exit 1; }
for cmd in git node npm; do command -v "$cmd" >/dev/null 2>&1 || fail "needs $cmd"; done
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' \
  || fail "needs Node 22.18 or newer (you have $(node -v))"

if [ -d "$DIR/.git" ]; then
  echo "→ updating $DIR"
  git -C "$DIR" config core.fileMode false # npm install -g marks the CLI executable; that's not a local change
  git -C "$DIR" pull --ff-only -q
else
  echo "→ downloading to $DIR"
  git clone -q --depth 1 "$REPO" "$DIR"
fi

cd "$DIR"
echo "→ installing (about a minute)"
# --loglevel=error, not --silent: --silent also hides the error that explains a failure.
npm ci --loglevel=error --no-audit --no-fund --no-update-notifier || fail "npm ci failed (error above). Fix it and run the installer again."
npm run build --loglevel=error >/dev/null || fail "building the dashboard failed (error above)."
npm install -g --loglevel=error --no-audit --no-fund ./packages/cli \
  || fail "could not install the relay command globally (error above). If it says EACCES: npm config set prefix ~/.npm-global, add ~/.npm-global/bin to your PATH, run the installer again."

BIN="$(npm prefix -g)/bin"
if ! command -v relay >/dev/null 2>&1; then
  echo "✓ relay installed in $BIN, but that folder is not on your PATH. Add this line to ~/.zshrc or ~/.bashrc:"
  echo "    export PATH=\"$BIN:\$PATH\""
  echo "  then open a new terminal."
else
  echo "✓ relay installed"
fi
echo
echo "Next, on this machine:"
echo "  relay serve                                      start Relay, leave it running"
echo "  relay login http://127.0.0.1:7788 --name you     once, in a second terminal"
echo "  relay claude --as builder                        start an agent, in your project's folder"
