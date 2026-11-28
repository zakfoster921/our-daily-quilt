#!/usr/bin/env bash
# One command for a Play Store bundle: prep (version + build bump, cleanup, sync) -> signed AAB -> verify.
#   npm run android:bundle
# Signing: set ANDROID_STORE_PASSWORD / ANDROID_KEY_PASSWORD (and optionally ANDROID_KEYSTORE_PATH,
# ANDROID_KEY_ALIAS) in your shell, or you will be asked for them (typed input is hidden, never saved).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

bash scripts/release-android-prep.sh

if [[ -z "${JAVA_HOME:-}" ]] && ! command -v java >/dev/null 2>&1; then
  JBR="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
  if [[ -d "$JBR" ]]; then export JAVA_HOME="$JBR"; fi
fi

KEYSTORE="${ANDROID_KEYSTORE_PATH:-$ROOT/android/ourdaily-release.keystore}"
if [[ ! -f "$KEYSTORE" && ! -f "android/app/$KEYSTORE" ]]; then
  echo "ERROR: keystore not found at $KEYSTORE (set ANDROID_KEYSTORE_PATH)"; exit 1
fi
export ANDROID_KEYSTORE_PATH="$KEYSTORE"
if [[ -z "${ANDROID_STORE_PASSWORD:-}" ]]; then
  read -rsp "Keystore password: " ANDROID_STORE_PASSWORD; echo; export ANDROID_STORE_PASSWORD
fi
if [[ -z "${ANDROID_KEY_PASSWORD:-}" ]]; then
  read -rsp "Key password (Enter = same as keystore): " ANDROID_KEY_PASSWORD; echo
  export ANDROID_KEY_PASSWORD="${ANDROID_KEY_PASSWORD:-$ANDROID_STORE_PASSWORD}"
fi

echo "==> gradle bundleRelease"
(cd android && ./gradlew clean bundleRelease)

AAB="android/app/build/outputs/bundle/release/app-release.aab"
echo "==> verify bundle"
python3 scripts/check-aab.py "$AAB"

CODE="$(grep -o 'versionCode [0-9]*' android/app/build.gradle | grep -o '[0-9]*')"
echo "$CODE" > android/last-built-versioncode.txt
echo ""
echo "Upload: $ROOT/$AAB"
command -v open >/dev/null 2>&1 && open -R "$AAB" || true
