#!/usr/bin/env bash
# Unpacks a packaged macOS zip, checks its signature and version, then starts
# the app and waits for its bundled engine to answer.
# Usage: verify-mac-app.sh <zip> <version>
set -euo pipefail

zip="$1"
version="$2"
work="$(cd "$(mktemp -d)" && pwd -P)"
app="$work/Cut.app"
log="$work/app.log"
pid=""

cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || true
    sleep 2
  fi
  pkill -f "$app/" 2>/dev/null || true
  rm -rf "$work" 2>/dev/null || true
}
trap cleanup EXIT

ditto -x -k "$zip" "$work"
codesign --verify --deep --strict --verbose=1 "$app"

actual="$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")"
if [ "$actual" != "$version" ]; then
  echo "::error::Packaged app version is $actual, expected $version"
  exit 1
fi

CUT_DESKTOP_HEADLESS=1 \
CUT_DESKTOP_ALLOW_MULTI_INSTANCE=1 \
CUT_DESKTOP_USER_DATA_DIR="$work/user-data" \
CUT_DESKTOP_HOME_DIR="$work/cut-home" \
CUT_DESKTOP_DOWNLOADS_DIR="$work/exports" \
  "$app/Contents/MacOS/Cut" >"$log" 2>&1 &
pid=$!

for _ in $(seq 1 90); do
  if ! kill -0 "$pid" 2>/dev/null; then
    echo "::error::The packaged app exited early"
    cat "$log"
    exit 1
  fi
  for engine in $(pgrep -f "$app/Contents/Resources/bin/bun" || true); do
    port="$(lsof -nP -a -p "$engine" -iTCP -sTCP:LISTEN -Fn 2>/dev/null | sed -n 's/^n.*://p' | head -1 || true)"
    if [ -n "$port" ] && curl -fsS -m 5 "http://127.0.0.1:$port/api/health"; then
      echo
      echo "Cut $version started and its engine is healthy."
      exit 0
    fi
  done
  sleep 1
done

echo "::error::The packaged app's engine did not become healthy within 90s"
cat "$log"
exit 1
