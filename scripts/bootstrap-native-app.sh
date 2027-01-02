#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/apps/native"
cd "$APP"

if [[ -f android/gradlew || -d windows || -d linux ]]; then
  echo "Native platform scaffold already exists; leaving it untouched."
  exit 0
fi

TMP="$(mktemp -d)"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT

mkdir -p "$TMP/lib" "$TMP/test" "$TMP/android/app/src/main/kotlin/com/example/blitzshare"
cp pubspec.yaml "$TMP/pubspec.yaml"
cp analysis_options.yaml "$TMP/analysis_options.yaml"
cp README.md "$TMP/README.md"
cp lib/main.dart "$TMP/lib/main.dart"
cp test/widget_test.dart "$TMP/test/widget_test.dart"
cp android/app/src/main/AndroidManifest.xml "$TMP/android/AndroidManifest.xml"
cp -a android/app/src/main/kotlin/com/example/blitzshare/. "$TMP/android/app/src/main/kotlin/com/example/blitzshare/"

rm -rf android
flutter create --platforms=android,windows,linux --project-name blitzshare --org com.example .

# Current AndroidX plugins require Android API 36 at compile time.
sed -i -E 's/compileSdk = .*/compileSdk = 36/' android/app/build.gradle.kts
sed -i -E 's/minSdk = .*/minSdk = 23/' android/app/build.gradle.kts
grep -q 'compileSdk = 36' android/app/build.gradle.kts
grep -q 'minSdk = 23' android/app/build.gradle.kts

cp "$TMP/pubspec.yaml" pubspec.yaml
cp "$TMP/analysis_options.yaml" analysis_options.yaml
cp "$TMP/README.md" README.md
cp "$TMP/lib/main.dart" lib/main.dart
cp "$TMP/test/widget_test.dart" test/widget_test.dart
cp "$TMP/android/AndroidManifest.xml" android/app/src/main/AndroidManifest.xml
mkdir -p android/app/src/main/kotlin/com/example/blitzshare
cp -a "$TMP/android/app/src/main/kotlin/com/example/blitzshare/." android/app/src/main/kotlin/com/example/blitzshare/

flutter pub get
echo "Android, Windows, and Linux Flutter platform projects are ready."
