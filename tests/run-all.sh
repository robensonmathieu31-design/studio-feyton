#!/usr/bin/env bash
# Runs every automated test except the 30-minute export (npm run test:long).
# Needs: Node 18+, Playwright with Chromium, ffmpeg (for the test videos), Python 3 (local web server).
cd "$(dirname "$0")"
[ -f test-media/music.m4a ] || bash make-test-media.sh >/dev/null
mkdir -p test-output
PORT=${PORT:-8080}
export APP_URL=${APP_URL:-http://localhost:$PORT}
if ! curl -s -o /dev/null "$APP_URL/"; then
  (cd .. && python3 -m http.server "$PORT" >/dev/null 2>&1) & SERVER=$!
  trap 'kill $SERVER 2>/dev/null' EXIT
  sleep 1
fi
fail=0
run() { echo "=== $1"; shift; "$@" || { echo "!!! FAILED: $*"; fail=1; }; }
run "unit tests" node --test unit/*.test.mjs
run "Stage 1 end-to-end" node e2e.js
run "Step 1 reliability" node step1.js
run "preview / cancel / late video / offline" node review.js
run "back button during export" node nav.js
run "left-behind files cleanup" node orphan.js
run "Stage 1 project upgrade (data)" node upgrade.js
run "app update (service worker)" node sw-update.js
run "3A: full backup and restore (.feyton)" node backup.js
run "3A: damaged backups refused, cancel, no space" node restore-bad.js
run "3A: one tab at a time, media protection" node protect.js
run "3A: previous app version on 3A data" node old-copy.js
exit $fail
