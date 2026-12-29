#!/usr/bin/env bash
set -euo pipefail

REPO="https://github.com/Basheer-1/blitz-share"
BRANCH="feat/local-wifi-sharing"
APP_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/blitz-share"
RUNTIME_DIR="$APP_DIR/node"
SOURCE_DIR="$APP_DIR/source"
LOCAL_ENV="$APP_DIR/local-host.env"

for cmd in curl python3 tar sha256sum awk; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "$cmd is required."; exit 1; }
done

case "$(uname -m)" in
  x86_64|amd64) NODE_ARCH="x64" ;;
  aarch64|arm64) NODE_ARCH="arm64" ;;
  *) echo "Unsupported CPU architecture: $(uname -m)"; exit 1 ;;
esac

mkdir -p "$APP_DIR"
TMP_DIR="$(mktemp -d "$APP_DIR/.install.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Finding the latest Node.js 22 LTS runtime..."
NODE_VERSION="$(curl -fsSL https://nodejs.org/dist/index.json | python3 -c 'import json,sys; print(next(x["version"] for x in json.load(sys.stdin) if x["version"].startswith("v22.") and x.get("lts")))' )"
ARCHIVE="node-$NODE_VERSION-linux-$NODE_ARCH.tar.xz"

echo "Downloading and verifying Node.js $NODE_VERSION..."
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$ARCHIVE" -o "$TMP_DIR/$ARCHIVE"
curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt" -o "$TMP_DIR/SHASUMS256.txt"
EXPECTED_SHA="$(awk -v file="$ARCHIVE" '$2 == file || $2 == "*" file {print $1; exit}' "$TMP_DIR/SHASUMS256.txt")"
if [ -z "$EXPECTED_SHA" ]; then
  echo "Could not find the Node.js archive checksum."
  exit 1
fi
printf '%s  %s\n' "$EXPECTED_SHA" "$TMP_DIR/$ARCHIVE" | sha256sum --check --status || {
  echo "Node.js checksum verification failed."
  exit 1
}

mkdir -p "$TMP_DIR/node"
tar -xJf "$TMP_DIR/$ARCHIVE" --strip-components=1 -C "$TMP_DIR/node"
rm -rf "$RUNTIME_DIR"
mv "$TMP_DIR/node" "$RUNTIME_DIR"

echo "Downloading a clean copy of Blitz Share Local Host..."
rm -rf "$SOURCE_DIR"
mkdir -p "$SOURCE_DIR"
curl -fsSL "$REPO/archive/refs/heads/$BRANCH.tar.gz" | tar -xz --strip-components=1 -C "$SOURCE_DIR"

if [ ! -f "$LOCAL_ENV" ]; then
  cp "$SOURCE_DIR/apps/local-host/.env.example" "$LOCAL_ENV"
  echo "Created configuration at: $LOCAL_ENV"
fi
cp "$LOCAL_ENV" "$SOURCE_DIR/apps/local-host/.env"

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
