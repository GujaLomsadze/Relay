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
  git -C "$DIR" pull --ff-only -q
else
  echo "→ downloading to $DIR"
  git clone -q --depth 1 "$REPO" "$DIR"
fi

cd "$DIR"
echo "→ installing (about a minute)"
npm ci --silent --no-audit --no-fund
npm run build --silent >/dev/null
npm install -g --silent --no-audit --no-fund ./packages/cli

echo "✓ relay installed. Start your server with: relay serve"
