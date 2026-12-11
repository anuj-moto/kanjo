#!/usr/bin/env bash
# Shares Kanjō for testing (npm run share): a production build on port 3100, on the isolated test database
# (supabase/test-stack), behind a temporary public https link from Cloudflare, with the Mac kept awake. It stops by
# itself after HOURS hours (8 by default), or when stopped with Ctrl+C. The link changes every time it starts.
# Switched off on the public link: the developer sign-in list and Claude. Testers sign in with phone and PIN.
# The floor's screens poll every 2 seconds instead of using Realtime (KANJO_LIVE=off: a phone can't reach the test stack's
# Realtime on 127.0.0.1). Dish photos and logos don't load over the link either: storage stays on 127.0.0.1 too.
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
STATE="$ROOT/.share"; mkdir -p "$STATE"
HOURS=${HOURS:-8}
LOG="$STATE/session.log"; : > "$LOG"; rm -f "$STATE/url.txt"
say() { echo "[$(date '+%H:%M:%S')] $*" | tee -a "$LOG"; }

command -v cloudflared >/dev/null || { say "Install cloudflared first: brew install cloudflared"; exit 1; }
docker info >/dev/null 2>&1 || { say "Docker isn't running. Open Docker Desktop and try again."; exit 1; }
if [ "$(docker inspect -f '{{.State.Running}}' supabase_db_kanjo-test 2>/dev/null)" != "true" ]; then
  say "Starting the test database…"
  # The same stack the tests start (test/support/stack.ts), Realtime included.
  supabase start --workdir "$ROOT/supabase/test-stack" -x imgproxy,mailpit,edge-runtime,logflare,vector,supavisor,studio,postgres-meta >> "$LOG" 2>&1
fi

# The test database's keys and fresh one-off secrets, into this process only. Nothing is printed.
for i in $(seq 30); do
  ENV="$(supabase status -o json --workdir "$ROOT/supabase/test-stack" 2>/dev/null | python3 -c '
import json, sys, secrets, shlex
s = json.load(sys.stdin)
assert s["API_URL"] == "http://127.0.0.1:55321", "not the test stack"
env = {"SUPABASE_URL": s["API_URL"], "SUPABASE_PUBLISHABLE_KEY": s["PUBLISHABLE_KEY"], "SUPABASE_SECRET_KEY": s["SECRET_KEY"], "SUPABASE_JWT_SECRET": s["JWT_SECRET"],
       "KANJO_SESSION_SECRET": secrets.token_hex(32), "KANJO_ADMIN_TOKEN": secrets.token_hex(24), "CRON_SECRET": secrets.token_hex(24),
       "POSTMARK_INBOUND_PASSWORD": secrets.token_hex(24), "POSTMARK_INBOUND_USER": "postmark",
       "KANJO_DEV_LOGIN": "0", "ANTHROPIC_API_KEY": "", "NEXT_TELEMETRY_DISABLED": "1",
       "KANJO_LIVE": "off", "KANJO_LIVE_POLL_MS": "2000"}
print("\n".join(f"export {k}={shlex.quote(v)}" for k, v in env.items()))
' 2>/dev/null)" && [ -n "$ENV" ] && break
  sleep 2
done
eval "$ENV"
[ -n "${SUPABASE_SECRET_KEY:-}" ] || { say "Could not read the test database's keys."; exit 1; }

cleanup() {
  say "Stopping."
  [ -n "${TUNNEL:-}" ] && kill "$TUNNEL" 2>/dev/null
  [ -n "${APP:-}" ] && kill "$APP" 2>/dev/null
  [ -n "${AWAKE:-}" ] && kill "$AWAKE" 2>/dev/null
  pkill -f "next start -p 3100" 2>/dev/null
  rm -f "$STATE/url.txt"
}
trap cleanup EXIT INT TERM

cd "$ROOT/apps/web"
say "Building the app…"
npx next build >> "$LOG" 2>&1 || { say "The build failed; see .share/session.log."; exit 1; }
npx next start -p 3100 >> "$LOG" 2>&1 & APP=$!
for i in $(seq 60); do curl -sf -o /dev/null http://localhost:3100/api/health && break; sleep 1; done
curl -sf -o /dev/null http://localhost:3100/api/health || { say "The app didn't start; see .share/session.log."; exit 1; }

caffeinate -dimsu -t $((HOURS * 3600)) & AWAKE=$!
cloudflared tunnel --no-autoupdate --url http://localhost:3100 > "$STATE/tunnel.log" 2>&1 & TUNNEL=$!
for i in $(seq 60); do URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$STATE/tunnel.log" | head -1); [ -n "$URL" ] && break; sleep 1; done
[ -n "${URL:-}" ] || { say "The link didn't open; see .share/tunnel.log."; exit 1; }
echo "$URL" > "$STATE/url.txt"
say "Shared at $URL until $(date -v+${HOURS}H '+%H:%M'). Keep the Mac plugged in, awake and online."

END=$(( $(date +%s) + HOURS * 3600 ))
while [ "$(date +%s)" -lt "$END" ]; do
  kill -0 "$APP" 2>/dev/null || { say "The app stopped."; exit 1; }
  kill -0 "$TUNNEL" 2>/dev/null || { say "The link closed."; exit 1; }
  sleep 30
done
say "Time's up."
