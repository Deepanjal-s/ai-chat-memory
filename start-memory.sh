#!/usr/bin/env bash
# Starts Conversation Memory on http://localhost:3000 and opens it in the browser (Linux and macOS).
# Builds the app first when there is no build yet, or when the code is newer. Stop it with Ctrl+C.
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env.local ] || { echo 'No .env.local yet. Follow "Quickstart" in README.md first.' >&2; exit 1; }
port="${PORT:-3000}"
if [ ! -f .next/BUILD_ID ] || [ -n "$(find src package-lock.json next.config.ts -newer .next/BUILD_ID -print -quit)" ]; then
  [ -d node_modules ] || npm ci
  npm run build
fi
open_page() {
  for _ in $(seq 60); do
    if curl -s -o /dev/null "http://localhost:$port/login"; then
      if command -v xdg-open >/dev/null; then xdg-open "http://localhost:$port"; elif command -v open >/dev/null; then open "http://localhost:$port"; fi
      return
    fi
    sleep 1
  done
}
[ -n "${NO_BROWSER:-}" ] || open_page >/dev/null 2>&1 &
exec npm run start -- -p "$port"
