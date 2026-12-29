#!/usr/bin/env bash
set -euo pipefail

REPO="https://github.com/Basheer-1/blitz-share"
BRANCH="feat/local-wifi-sharing"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/blitz-share"
RUNTIME_DIR="$APP_DIR/node"
SOURCE_DIR="$APP_DIR/source"

command -v curl >/dev/null || { echo "curl is required."; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required."; exit 1; }
command -v tar >/dev/null || { echo "tar is required."; exit 1; }

case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *) echo "Unsupported CPU architecture: $(uname -m)"; exit 1 ;;
esac

echo "Finding the latest Node.js 22 LTS runtime..."
NODE_VERSION="$(curl -fsSL https://nodejs.org/dist/index.json | python3 -c 'import json,sys; print(next(x["version"] for x in json.load(sys.stdin) if x["version"].startswith("v22.") and x.get("lts")))' )"

mkdir -p "$APP_DIR" "$RUNTIME_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading Node.js $NODE_VERSION..."
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-$NODE_ARCH.tar.xz" -o "$TMP_DIR/node.tar.xz"
rm -rf "$RUNTIME_DIR"
mkdir -p "$RUNTIME_DIR"
tar -xJf "$TMP_DIR/node.tar.xz" --strip-components=1 -C "$RUNTIME_DIR"

echo "Downloading Blitz Share Local Host..."
mkdir -p "$SOURCE_DIR"
curl -fsSL "https://codeload.github.com/Basheer-1/blitz-share/tar.gz/refs/heads/$BRANCH" \
  | tar -xz --strip-components=1 -C "$SOURCE_DIR"

if [ ! -f "$SOURCE_DIR/apps/local-host/.env" ]; then
  cp "$SOURCE_DIR/apps/local-host/.env.example" "$SOURCE_DIR/apps/local-host/.env"
fi

echo "Installing helper dependencies and compiling..."
"$RUNTIME_DIR/bin/npm" install --prefix "$SOURCE_DIR" --no-audit --no-fund
"$RUNTIME_DIR/bin/npm" run build:local --prefix "$SOURCE_DIR"

echo
echo "Blitz Share Local Host is starting."
echo "Keep this terminal open while Local Wi-Fi Sharing is in use."
echo "Then open https://blitz-share.vercel.app/local/ on this computer."
echo
cd "$SOURCE_DIR/apps/local-host"
exec "$RUNTIME_DIR/bin/node" --env-file=.env dist/server.js
