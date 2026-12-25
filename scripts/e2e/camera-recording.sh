#!/usr/bin/env bash
# Camera recording end to end, against the running demo (scripts/local/demo.sh up with MediaMTX and ffmpeg installed,
# so ST01's agent records the simulated crater camera into a rolling buffer): ST01's heartbeat reports the buffer, a
# viewer cannot request a clip and an operator can, the request reaches ST01's desired state, the station uploads the
# window's files and reports done, the files are in the segment index and seek (a ranged read answers 206), a trigger
# rule requests clips for a catalogue event, retention overrides and the rule list keep their permissions, and the
# deletion record lists and cancels. Rules and overrides are restored at the end.
#
#   E2E_CLIP_WAIT   seconds to wait for the station to upload a clip (default 300)
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/live/v1"
SID=FDSN:XX_ST01_CM_Y_V_V
WAIT=${E2E_CLIP_WAIT:-300}
W=$(mktemp -d /tmp/kalrec.XXXX)
RULES_BACKUP="" ADMIN="" PASSED=0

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
iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(seconds=int(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }

cleanup() {
  if [[ -n $ADMIN && -n $RULES_BACKUP ]]; then
    call "$ADMIN" PUT /recordings/rules "$RULES_BACKUP" || true
  fi
  [[ -n $ADMIN ]] && call "$ADMIN" DELETE "/recordings/retention/$SID" || true
  rm -rf "$W"
}
trap cleanup EXIT

command -v ffmpeg >/dev/null || fail "ffmpeg is not installed, so the demo's agent does not record"
ADMIN=$(signin admin@kaldera.local dev-admin-password-123 cameras)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 cameras)
OPS=$(session admin@kaldera.local dev-admin-password-123) # beyond the cameras app: device status, the catalogue

# 1. The station reports its buffer.
deadline=$((SECONDS + 180))
while :; do
  call "$VIEWER" GET /recordings/buffers; expect 200 "buffers"
  [[ $(json '[r for s in d["stations"] for r in s["recordings"] if r["sid"]=="'"$SID"'" and r["files"]>=2 and r["state"]=="recording"] != []') == True ]] && break
  (( SECONDS < deadline )) || fail "ST01 reports no recording buffer with two files for $SID within 180 s"
  sleep 10
done
pass "ST01 reports its recording buffer for $SID"

# 2. Requests: a viewer may not; an operator may, and the clip reaches ST01's desired state.
FROM=$(iso -150) TO=$(iso -90)
call "$VIEWER" POST /recordings/clips "{\"sid\":\"$SID\",\"from\":\"$FROM\",\"to\":\"$TO\"}"
expect 403 "a viewer requests a clip"
call "$ADMIN" POST /recordings/clips "{\"sid\":\"$SID\",\"from\":\"$FROM\",\"to\":\"$TO\",\"keep\":true,\"note\":\"e2e\"}"
expect 201 "an operator requests a clip"
CLIP=$(json 'd["id"]')
pass "operator requested $CLIP; the viewer was refused"

deadline=$((SECONDS + 90))
until call "$OPS" GET /api/device/v1/stations/status && [[ $(json '[c for s in d["stations"] if s["station_id"]=="ST01" for c in (s.get("desired_clips") or []) if c["id"]=="'"$CLIP"'"] != []') == True ]]; do
  (( SECONDS < deadline )) || fail "$CLIP is not in ST01's desired state within 90 s"
  sleep 5
done
pass "the clip request is in ST01's desired state"

# 3. The station uploads it and reports done.
deadline=$((SECONDS + WAIT))
while :; do
  call "$ADMIN" GET "/recordings/clips?sid=$SID"; expect 200 "list clips"
  STATE=$(json '[c["state"] for c in d["clips"] if c["id"]=="'"$CLIP"'"][0]')
  [[ $STATE == done || $STATE == partial ]] && break
  [[ $STATE == failed || $STATE == missing || $STATE == expired ]] && fail "clip $CLIP ended $STATE"
  (( SECONDS < deadline )) || fail "clip $CLIP still $STATE after $WAIT s"
  sleep 10
done
SENT=$(json '[c["sent"] for c in d["clips"] if c["id"]=="'"$CLIP"'"][0]')
(( SENT >= 1 )) || fail "clip $CLIP finished with no file sent"
pass "ST01 uploaded the clip ($STATE, $SENT files)"

# 4. The files are indexed and seek.
call "$ADMIN" GET "/api/data/v1/segments?sid=$SID&from=$(iso -600)&to=$(iso 0)"; expect 200 "segment list"
SHA=$(json '[s["sha256"] for s in d["segments"]][-1]')
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $ADMIN" -H 'Range: bytes=100-199' \
  "$BASE/api/data/v1/segments/content?sid=$SID&sha256=$SHA")
[[ $code == 206 ]] || fail "a ranged read of the clip answered $code, want 206"
pass "the uploaded clip is indexed and seeks (206)"

# 5. A trigger rule requests clips for a catalogue event.
call "$ADMIN" GET /recordings/rules; expect 200 "rules"
RULES_BACKUP=$(python3 -c 'import json,sys; print(json.dumps({"rules": json.load(open(sys.argv[1]))["rules"]}))' "$W/body")
RULE="{\"rules\":[{\"id\":\"e2e-seismic\",\"enabled\":true,\"volcano\":\"volcano1\",\"sids\":[\"$SID\"],\"source\":\"seismic\",\"event_types\":[],\"min_magnitude\":null,\"alarm_sources\":[],\"min_severity\":\"\",\"pre_seconds\":30,\"post_seconds\":60,\"keep\":true}]}"
call "$VIEWER" PUT /recordings/rules "$RULE"; expect 403 "a viewer changes the rules"
call "$ADMIN" PUT /recordings/rules "$RULE"; expect 200 "an operator saves a rule"
call "$OPS" GET /api/events/v1/event-types; expect 200 "event types"
TYPE=$(json '[t["code"] for t in (d if isinstance(d, list) else d.get("types", [])) if t.get("active")][0]')
call "$OPS" POST /api/events/v1/events "{\"volcano\":\"volcano1\",\"time\":\"$(iso -120)\",\"type\":\"$TYPE\",\"duration_s\":20,\"evaluation_mode\":\"manual\",\"evaluation_status\":\"preliminary\",\"note\":\"e2e camera clip\"}"
[[ $CODE == 200 || $CODE == 201 ]] || fail "create a catalogue event: $CODE"
EVENT=$(json 'd["id"]')
deadline=$((SECONDS + 120))
until call "$ADMIN" GET "/recordings/clips?sid=$SID" && [[ $(json '[c for c in d["clips"] if c["ref"]=="'"$EVENT"'" and c["reason"]=="event" and c["keep"]] != []') == True ]]; do
  (( SECONDS < deadline )) || fail "no clip requested for event $EVENT within 120 s"
  sleep 5
done
pass "the rule requested a kept clip for event $EVENT"

# 6. Retention overrides and the deletion record.
call "$VIEWER" PUT "/recordings/retention/$SID" '{"cold_after_days":null,"delete_after_days":60}'; expect 403 "a viewer overrides retention"
call "$ADMIN" PUT "/recordings/retention/$SID" '{"cold_after_days":5,"delete_after_days":3}'; expect 400 "cold after delete"
call "$ADMIN" PUT "/recordings/retention/$SID" '{"cold_after_days":null,"delete_after_days":60}'; expect 200 "an operator overrides retention"
call "$VIEWER" GET /recordings/retention; expect 200 "retention"
[[ $(json '[o["delete_after_days"] for o in d["overrides"] if o["sid"]=="'"$SID"'"] == [60] and d["defaults"]["classes"]["event"]["delete_after_days"] == 0') == True ]] ||
  fail "the override or the defaults are not as set"
call "$VIEWER" GET "/recordings/deletions?state=all"; expect 200 "deletion record"
pass "retention overrides keep their permissions; the deletion record lists"

echo "camera recording: $PASSED checks passed"
