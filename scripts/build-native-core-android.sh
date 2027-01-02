#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
NDK_ROOT="${ANDROID_NDK_HOME:-${NDK_HOME:-}}"

if [[ -z "$NDK_ROOT" ]]; then
  if [[ -z "$SDK_ROOT" || ! -d "$SDK_ROOT/ndk" ]]; then
    echo "Android NDK not found. Set ANDROID_HOME and install an NDK in Android SDK Manager." >&2
    exit 1
  fi
  NDK_ROOT="$(find "$SDK_ROOT/ndk" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
fi

if [[ -z "$NDK_ROOT" || ! -d "$NDK_ROOT" ]]; then
  echo "ANDROID_NDK_HOME does not point to a valid Android NDK." >&2
  exit 1
fi
if ! command -v cargo-ndk >/dev/null 2>&1; then
  echo "cargo-ndk is required. Install it with: cargo install cargo-ndk --locked" >&2
  exit 1
fi

export ANDROID_NDK_HOME="$NDK_ROOT"
export NDK_HOME="$NDK_ROOT"
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
mkdir -p "$ROOT/apps/native/android/app/src/main/jniLibs"
cargo ndk \
  -t arm64-v8a \
  -t armeabi-v7a \
  -t x86_64 \
  --platform 23 \
  -o "$ROOT/apps/native/android/app/src/main/jniLibs" \
  build --release --manifest-path "$ROOT/packages/native-core/Cargo.toml"

echo "Rust native core built for Android arm64-v8a, armeabi-v7a, and x86_64."
