#!/usr/bin/env bash
# Live camera streaming end to end, against the running demo (scripts/local/demo.sh up, whose camera simulators publish
# st01-crater and alpha-crater to the relay): the live settings and who may change them, the always-on cap per
# place, time to first frame before (pulled on demand) and after (always on) measured by reading each feed from the
# relay with the token of someone who may watch the feeds' restricted places, the relay's bitrate for an always-on
# feed, the sub stream and HLS through the same auth hook, a player session report reaching the feed health view, and
# the offline list the health service reads. Feeds and settings are restored at the end.
#
#   E2E_SAMPLES   reads per feed and mode (default 3)
#   E2E_FEEDS     feeds to measure (default "st01-crater alpha-crater"), each at its own place
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/live/v1"
RTSP=${E2E_RELAY_RTSP:-127.0.0.1:8554}
SAMPLES=${E2E_SAMPLES:-3}
read -r -a FEEDS <<<"${E2E_FEEDS:-st01-crater alpha-crater}"
W=$(mktemp -d /tmp/kalcams.XXXX)
BACKUP="" SETTINGS_BACKUP="" ADMIN="" PASSED=0

fail() { echo "FAIL: $*" >&2; [[ -s $W/body ]] && { echo "--- last body:" >&2; head -c 2000 "$W/body" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }
json() { python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(eval(sys.argv[2], {"d": d}))' "$W/body" "$1"; }

call() { # call <token> <method> <path> [body] -> status in $CODE, body in $W/body
  local tok=$1 method=$2 path=$3 body=${4:-} url
  url=$API$path
  [[ $path == /api/* ]] && url=$BASE$path
  local args=(-s -o "$W/body" -w '%{http_code}' -X "$method")
  [[ -n $tok ]] && args+=(-H "Authorization: Bearer $tok")
  [[ -n $body ]] && args+=(-H 'Content-Type: application/json' --data "$body")
  CODE=$(curl "${args[@]}" "$url")
}
expect() { [[ $CODE == "$1" ]] || fail "$2: got $CODE, want $1"; }

session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
signin() { # signin <email> <password> <audience>
  local user
  user=$(session "$1" "$2")
  [[ ${E2E_SESSION_TOKENS:-} == 1 ]] && { echo "$user"; return; }
  curl -sf -X POST -H "Authorization: Bearer $user" "$BASE/api/iam/v1/tokens:exchange" -d "{\"audience\":\"$3\",\"ttl_seconds\":1800}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "token exchange for $1 ($3)"
}

# feed_input <id> <python dict of changes>: the feed's saved settings as a PUT body (the password is kept).
feed_input() {
  python3 - "$BACKUP" "$1" "$2" <<'PY'
import json, sys
f = {x["id"]: x for x in json.loads(sys.argv[1])}[sys.argv[2]]
keys = ("site_id", "asset_id", "label", "source_url", "username", "transport", "sub_source_url", "warm", "jitter_ms", "hls", "still_sid")
body = {k: f[k] for k in keys if f.get(k) is not None}
body.update(eval(sys.argv[3]))
print(json.dumps(body))
PY
}
put_feed() { # put_feed <id> <changes>
  call "$ADMIN" PUT "/feeds/$1" "$(feed_input "$1" "$2")"
  expect 200 "change $1 ($2)"
}
backup_field() { python3 -c 'import json,sys; print([f for f in json.loads(sys.argv[1]) if f["id"]==sys.argv[2]][0][sys.argv[3]])' "$BACKUP" "$1" "$2"; }
state() { # state <id> <python expr on the feed f>
  call "$ADMIN" GET /feeds; expect 200 "list feeds"
  python3 -c 'import json,sys; f=[x for x in json.load(open(sys.argv[1]))["feeds"] if x["id"]==sys.argv[2]][0]; print(eval(sys.argv[3], {"f": f}))' "$W/body" "$1" "$2"
}
wait_for() { # wait_for <id> <python expr on f> <seconds> <what>
  local deadline=$((SECONDS + $3))
  until [[ $(state "$1" "$2") == True ]]; do
    (( SECONDS < deadline )) || fail "$1: $4 within $3 s"
    sleep 2
  done
}

# first_frame <path>: ms from asking the relay for the path to the first decoded frame, read with the watcher's token.
first_frame() {
  python3 - "$RTSP" "$1" "$WATCHER" <<'PY'
import subprocess, sys, time, urllib.parse
relay, path, token = sys.argv[1:4]
# In the query: ffmpeg cuts an RTSP URL's user:password at 127 bytes, shorter than a token.
url = f"rtsp://{relay}/{path}?token={urllib.parse.quote(token, safe='')}"
t0 = time.monotonic()
try:
    r = subprocess.run(["ffmpeg", "-v", "error", "-rtsp_transport", "tcp", "-i", url, "-frames:v", "1", "-f", "null", "-"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30)
    ok = r.returncode == 0
except subprocess.TimeoutExpired:
    ok = False
print(round((time.monotonic() - t0) * 1000) if ok else "fail")
PY
}
median() { python3 -c 'import statistics,sys; v=[int(x) for x in sys.argv[1:] if x!="fail"]; print(round(statistics.median(v)) if v else "fail")' "$@"; }

cleanup() {
  set +e
  call "$ADMIN" DELETE /feeds/e2e-second-warm
  if [[ -n $BACKUP ]]; then
    for id in "${FEEDS[@]}"; do call "$ADMIN" PUT "/feeds/$id" "$(feed_input "$id" '{}')"; done
  fi
  [[ -n $SETTINGS_BACKUP ]] && call "$ADMIN" PUT /settings "$SETTINGS_BACKUP"
  rm -rf "$W"
}
trap cleanup EXIT

command -v ffmpeg >/dev/null || fail "ffmpeg is needed to read the feeds"
[[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/live/readyz") == 200 ]] || fail "the live service is not ready behind the console"
pass "the live service is ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 cameras)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 cameras)
# The demo's feeds are at restricted places, which a viewer may not watch.
WATCHER=$ADMIN
pass "admin and viewer signed in with tokens for the Cameras app"

# --- Settings
call "$ADMIN" GET /settings; expect 200 "admin reads the live settings"
SETTINGS_BACKUP=$(json 'json.dumps({k: d[k] for k in ("warm_per_site", "offline_warn_minutes", "page_sessions")})' 2>/dev/null ||
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(json.dumps({k: d[k] for k in ("warm_per_site","offline_warn_minutes","page_sessions")}))' "$W/body")
call "$VIEWER" PUT /settings '{"warm_per_site":5,"offline_warn_minutes":10,"page_sessions":6}'; expect 403 "viewer changes the live settings"
call "$ADMIN" PUT /settings '{"warm_per_site":1,"offline_warn_minutes":0,"page_sessions":6}'; expect 400 "a zero offline warning"
call "$ADMIN" PUT /settings '{"warm_per_site":1,"offline_warn_minutes":1,"page_sessions":6}'; expect 200 "admin sets one always-on feed per place"
call "$ADMIN" GET /feeds; expect 200 "list feeds"
[[ $(json 'd["player"]["page_sessions"]') == 6 ]] || fail "the feed list does not carry the page's session cap"
pass "only platform operators change the live settings; the feed list carries the player's limits"

BACKUP=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["feeds"]))' "$W/body")
for id in "${FEEDS[@]}"; do
  [[ $(python3 -c 'import json,sys; print(any(f["id"]==sys.argv[2] for f in json.loads(sys.argv[1])))' "$BACKUP" "$id") == True ]] || fail "the demo has no feed $id"
done
pass "the demo's feeds are there: ${FEEDS[*]}"

# --- Before: pulled on demand
for id in "${FEEDS[@]}"; do put_feed "$id" '{"warm": False}'; done
COLD=()
for id in "${FEEDS[@]}"; do
  samples=()
  for _ in $(seq "$SAMPLES"); do
    wait_for "$id" 'not (f["state"] or {}).get("ready")' 60 "the relay stops pulling a feed nobody watches"
    samples+=("$(first_frame "live/$id")")
  done
  m=$(median "${samples[@]}")
  [[ $m != fail ]] || fail "$id: no frame read from the relay on demand"
  COLD+=("$m")
done
pass "on demand, first frame (ms): ${COLD[*]}"

# --- The cap per place
SITE=$(backup_field "${FEEDS[0]}" site_id)
put_feed "${FEEDS[0]}" '{"warm": True}'
call "$ADMIN" PUT /feeds/e2e-second-warm "$(python3 -c 'import json,sys; print(json.dumps({"site_id": sys.argv[1], "label": "e2e second warm", "source_url": "rtsp://127.0.0.1:8554/sim/none", "warm": True}))' "$SITE")"
expect 409 "a second always-on feed at the same place"
pass "a place gets no more always-on feeds than the settings allow"

# --- After: always on
for id in "${FEEDS[@]:1}"; do put_feed "$id" '{"warm": True}'; done
WARM=()
for id in "${FEEDS[@]}"; do
  wait_for "$id" '(f["state"] or {}).get("ready") and f["warm_held"]' 60 "an always-on feed is pulled without viewers"
  samples=()
  for _ in $(seq "$SAMPLES"); do samples+=("$(first_frame "live/$id")"); sleep 1; done
  m=$(median "${samples[@]}")
  [[ $m != fail ]] || fail "$id: no frame read from the relay while always on"
  WARM+=("$m")
done
pass "always on, first frame (ms): ${WARM[*]}"
wait_for "${FEEDS[0]}" '((f["state"] or {}).get("kbps") or 0) > 0' 60 "the relay's bitrate is measured"
pass "the relay's incoming bitrate is shown: $(state "${FEEDS[0]}" 'f["state"]["kbps"]') kbit/s for ${FEEDS[0]}"

# --- Sub stream and HLS through the same hook
id=${FEEDS[0]}
MAIN=$(backup_field "$id" source_url)
put_feed "$id" "{'warm': True, 'sub_source_url': '$MAIN', 'hls': True}"
[[ $(state "$id" 'f["sub_path"]') == "live/$id/sub" ]] || fail "no sub path for $id"
[[ $(first_frame "live/$id/sub") != fail ]] || fail "the sub stream gives no frame"
pass "the sub stream is a relay path of its own: live/$id/sub"
deadline=$((SECONDS + 30))
# As a browser does: the relay first redirects to set a cookie, then serves the playlist.
until CODE=$(curl -s -L -c "$W/hls-cookies" -b "$W/hls-cookies" -o "$W/body" -w '%{http_code}' -H "Authorization: Bearer $WATCHER" "$BASE/api/live-hls/live/$id/index.m3u8") && [[ $CODE == 200 ]]; do
  (( SECONDS < deadline )) || fail "HLS playlist for $id: got $CODE"
  sleep 2
done
grep -q '#EXTM3U' "$W/body" || fail "the HLS answer is not a playlist"
put_feed "$id" "{'warm': True, 'hls': False}"
CODE=$(curl -s -L -c "$W/hls-cookies" -b "$W/hls-cookies" -o "$W/body" -w '%{http_code}' -H "Authorization: Bearer $WATCHER" "$BASE/api/live-hls/live/$id/index.m3u8")
[[ $CODE == 401 || $CODE == 403 ]] || fail "HLS on a feed that does not allow it: got $CODE"
pass "low-latency HLS plays where the feed allows it, and is refused where not"

# --- Player reports and health
call "$WATCHER" POST "/feeds/$id/sessions" '{"transport":"webrtc","stream":"main","first_frame_ms":420,"duration_ms":30000,"stalls":1,"freeze_ms":200,"rtt_ms":30,"fps":5,"width":1280,"height":720,"keyframe_ms":2000}'
expect 204 "a viewer reports a session"
call "$WATCHER" POST "/feeds/$id/sessions" '{"transport":"rtsp","stream":"main","duration_ms":1}'; expect 400 "a malformed report"
call "$VIEWER" GET /feeds/health; expect 200 "viewer reads feed health"
[[ $(json "any(f['id']=='$id' for f in d['feeds'])") == False ]] || fail "a viewer sees the health of feeds they do not manage"
call "$ADMIN" GET /feeds/health; expect 200 "admin reads feed health"
[[ $(json "[f for f in d['feeds'] if f['id']=='$id'][0]['sessions'] >= 1") == True ]] || fail "the reported session is not counted"
pass "player sessions reach the feed health view, for those who manage the feed only"
echo "--- players' first picture, last 24 h: $(json "'; '.join(f\"{f['id']} p50 {f['first_frame_p50_ms']} p95 {f['first_frame_p95_ms']} ms (always on {f['warm_first_frame_p50_ms']}, on demand {f['cold_first_frame_p50_ms']})\" for f in d['feeds'])")"
call "$ADMIN" GET /feeds/offline; expect 403 "the offline list through the Cameras app"
# The health service's own token (deploy/local/config/tokens.json), as the health service reads it.
call dev-service-health-0000000000011 GET /feeds/offline; expect 200 "the offline list"
pass "the health service's offline list answers ($(json 'len(d["feeds"])') always-on feeds offline past $(json 'd["minutes"]') min)"

echo
printf '%-20s %14s %14s\n' feed "on demand" "always on"
for i in "${!FEEDS[@]}"; do printf '%-20s %11s ms %11s ms\n' "${FEEDS[$i]}" "${COLD[$i]}" "${WARM[$i]}"; done
echo
echo "$PASSED checks passed"
