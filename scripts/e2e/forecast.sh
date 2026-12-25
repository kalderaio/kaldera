#!/usr/bin/env bash
# Forecasting end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with real sign-ins:
# who may do what, failure forecasts (preview, a stored fit with its hindcast, deletion), ambient-noise dv/v (pairs,
# combined series, daily correlations, a recompute request), and multi-parameter alarm rules in the alarms service
# (a rule saved with history, its state, a back-test over recorded series, the alarm it raises on the board and its
# clearing after a rollback). The fit and the rule change are undone at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
API="$BASE/api/forecast/v1"
ALARMS="/api/alarms/v1"
VOLCANO=${E2E_VOLCANO:-volcano1}
WAIT_S=${E2E_WAIT_S:-180}
W=$(mktemp -d /tmp/kalfc.XXXX)
FIT="" ADMIN="" RULES_FROM="" PASSED=0
RULE_ID=e2e-forecast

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
iso() { python3 -c 'import datetime,sys; print((datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0) + datetime.timedelta(hours=float(sys.argv[1]))).strftime("%Y-%m-%dT%H:%M:%SZ"))' "$1"; }

# The criteria document with the e2e rule removed (or added, with "add"), at the current version.
rules_doc() {
  python3 - "$W/criteria" "$1" "$RULE_ID" <<'PY'
import json, sys
cur = json.load(open(sys.argv[1]))
doc = cur.get("doc") or {"rules": []}
rules = [r for r in doc.get("rules", []) if r["id"] != sys.argv[3]]
if sys.argv[2] == "add":
    rules.append({
        "id": sys.argv[3], "display_name": "E2E forecast rule", "enabled": True, "severity": "low", "match": "all", "hold_h": 0,
        "conditions": [{"input": {"kind": "event_rate"}, "measure": "count", "window_h": 24, "op": ">=", "value": 0}],
    })
print(json.dumps({"version": cur.get("version", 0), "doc": doc | {"rules": rules}, "note": "e2e-forecast"}))
PY
}
criteria() { # fetch the volcano's criteria entry into $W/criteria (version 0 when there is none)
  call "$ADMIN" GET "$ALARMS/criteria/$VOLCANO"
  if [[ $CODE == 404 ]]; then echo '{"version":0,"doc":{"rules":[]}}' >"$W/criteria"; else expect 200 "criteria"; cp "$W/body" "$W/criteria"; fi
}

cleanup() {
  set +e
  [[ -n $FIT ]] && call "$ADMIN" DELETE "/ffm/fits/$FIT"
  if [[ -n $RULES_FROM ]]; then
    criteria
    call "$ADMIN" PUT "$ALARMS/criteria/$VOLCANO" "$(rules_doc remove)"
  fi
  rm -rf "$W"
}
trap cleanup EXIT

for svc in forecast alarms events; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
pass "the forecast, alarms and events services are ready behind the console's proxy"

ADMIN=$(signin admin@kaldera.local dev-admin-password-123 forecast)
ANALYST=$(signin analyst@kaldera.local dev-analyst-password-123 forecast)
VIEWER=$(signin viewer@kaldera.local dev-viewer-password-123 forecast)
BOARD=$(signin viewer@kaldera.local dev-viewer-password-123 alarms)
pass "admin, analyst and viewer signed in with tokens for the Forecast app"

# --- Who may do what
call "" GET "/volcanoes"; expect 401 "no token"
call "$VIEWER" GET "/volcanoes"; expect 200 "viewer lists volcanoes"
[[ $(json "any(v['id'] == '$VOLCANO' for v in d['volcanoes'])") == True ]] || fail "$VOLCANO is not listed"
call "$VIEWER" POST /ffm/fits '{}'; expect 403 "viewer stores a fit"
call "$ANALYST" POST /ffm/fits '{}'; expect 403 "analyst stores a fit"
call "$VIEWER" POST /dvv/recompute "{\"volcano\":\"$VOLCANO\"}"; expect 403 "viewer asks for a recompute"
call "$VIEWER" DELETE /ffm/fits/ff_none; expect 403 "viewer deletes a fit"
call "$VIEWER" PUT "$ALARMS/criteria/$VOLCANO" '{}'; expect 403 "viewer changes alarm rules"
call "$ADMIN" POST /ffm/fits '{}'; expect 400 "admin sends an empty fit"
pass "viewers read; only reviewers store fits, recompute dv/v and change alarm rules"

# --- Failure forecasts
call "$VIEWER" GET /inputs; expect 200 "input kinds"
[[ $(json "sorted(k['kind'] for k in d['kinds'])") == "['dr', 'event_rate', 'rsam', 'tilt_rate']" ]] || fail "input kinds"
call "$VIEWER" POST /ffm/preview "{\"volcano\":\"nowhere\",\"input\":{\"kind\":\"event_rate\"}}"; expect 404 "unknown volcano"
call "$VIEWER" POST /ffm/preview "{\"volcano\":\"$VOLCANO\",\"input\":{\"kind\":\"rsam\"}}"; expect 400 "rsam without a station"
FFM="{\"volcano\":\"$VOLCANO\",\"input\":{\"kind\":\"event_rate\"},\"start\":\"$(iso -168)\",\"end\":\"$(iso 0)\",\"bin_h\":3,\"methods\":[\"linear\",\"mle\"]}"
call "$VIEWER" POST /ffm/preview "$FFM"; expect 200 "preview"
[[ $(json '"Decision support" in d["result"]["label"] and set(d["result"]["fits"]) == {"linear", "mle"} and 55 <= len(d["result"]["bins"]["t"]) <= 57') == True ]] || fail "preview shape"
pass "a forecast preview over a week of hourly event counts: linear $(json 'd["result"]["fits"]["linear"]["ok"]'), mle $(json 'd["result"]["fits"]["mle"]["ok"]'), labelled decision support"

call "$ADMIN" POST /ffm/fits "${FFM%\}},\"label\":\"e2e-forecast\",\"note\":\"made by scripts/e2e/forecast.sh\"}"; expect 201 "store a fit"
FIT=$(json 'd["id"]')
[[ $(json 'd["name"].endswith("/fits/" + d["id"]) and d["created_by"] != ""') == True ]] || fail "fit shape"
call "$VIEWER" GET "/ffm/fits?volcano=$VOLCANO"; expect 200 "fits"
[[ $(json "any(f['id'] == '$FIT' and 'bins' not in f['result'] for f in d['fits'])") == True ]] || fail "the fit is not listed as a summary"
call "$VIEWER" GET "/ffm/fits/$FIT"; expect 200 "the fit"
[[ $(json '"bins" in d["result"] and "skill" in d["result"]') == True ]] || fail "the fit has no series or skill"
call "$ADMIN" DELETE "/ffm/fits/$FIT"; expect 204 "delete the fit"
call "$VIEWER" GET "/ffm/fits/$FIT"; expect 404 "deleted fit"
FIT=""
pass "a fit is stored with its series and hindcast skill, listed as a summary and removed"

# --- Ambient-noise dv/v
call "$VIEWER" GET "/dvv/pairs?volcano=$VOLCANO"; expect 200 "pairs"
NPAIRS=$(json 'len(d["pairs"])')
[[ $NPAIRS -ge 1 ]] || fail "$VOLCANO has no noise pairs (its settings need a noise block)"
PAIR=$(json 'd["pairs"][0]["pair"]')
deadline=$((SECONDS + WAIT_S))
until [[ $(json 'max(p["days"] for p in d["pairs"])') -ge 1 ]]; do
  ((SECONDS < deadline)) || fail "no daily correlation within ${WAIT_S}s"
  sleep 10
  call "$VIEWER" GET "/dvv/pairs?volcano=$VOLCANO"; expect 200 "pairs"
done
pass "$NPAIRS noise pairs on $VOLCANO; correlations are being made ($(json 'sum(p["days"] for p in d["pairs"])') pair-days)"

call "$VIEWER" GET "/dvv/series?volcano=$VOLCANO"; expect 200 "combined dv/v"
[[ $(json 'len(d["t"]) == len(d["dvv"]) == len(d["cc"]) == len(d["err"]) and isinstance(d["pairs"], list)') == True ]] || fail "series shape"
call "$VIEWER" GET "/dvv/series?volcano=$VOLCANO&pair=XX.NONE"; expect 404 "unknown pair"
call "$VIEWER" GET "/dvv/ccf?volcano=$VOLCANO&pair=$PAIR"; expect 200 "daily correlations"
[[ $(json 'len(d["days"]) == len(d["matrix"]) == len(d["windows"]) and 0 < len(d["lags_s"]) <= 600') == True ]] || fail "ccf shape"
call "$VIEWER" GET "/dvv/ccf?volcano=$VOLCANO"; expect 400 "ccf without a pair"
call "$ADMIN" POST /dvv/recompute "{\"volcano\":\"$VOLCANO\",\"from\":\"$(iso -24 | cut -c1-10)\"}"; expect 202 "recompute"
pass "dv/v by day with coherence, $(json 'len(d["days"])') days of $PAIR correlations, a recompute accepted"

# --- Multi-parameter alarm rules
call "$VIEWER" GET "$ALARMS/criteria-inputs?volcano=$VOLCANO"; expect 200 "rule inputs"
[[ $(json '"event_rate" in [k["kind"] for k in d["kinds"]]') == True ]] || fail "rule inputs"
[[ $(json 'next(k for k in d["kinds"] if k["kind"] == "event_rate")["unit"] == "events/h" and next(k for k in d["kinds"] if k["kind"] == "event_rate")["bin_s"] == 3600') == True ]] || fail "event rate per hourly bin"
[[ $(json 'next(k for k in d["kinds"] if k["kind"] == "dr")["waves"] == ["surface", "body"] and isinstance(d["pairs"], list)') == True ]] || fail "dr waves and dv/v pairs"
DR_STA=$(json 'd["stations"][0] if d["stations"] else ""')
RULE='{"id":"draft","display_name":"Draft","match":"all","conditions":[{"input":{"kind":"event_rate"},"measure":"count","window_h":6,"op":">=","value":1}]}'
call "$VIEWER" POST "$ALARMS/criteria-backtest" "{\"volcano\":\"$VOLCANO\",\"rule\":$RULE,\"start\":\"$(iso -168)\",\"step_s\":3600}"; expect 200 "back-test"
[[ $(json 'len(d["times"]) == len(d["fired"]) == len(d["conditions"][0]["values"]) and "episodes" in d') == True ]] || fail "back-test shape"
pass "a draft rule back-tested over a week: $(json 'len(d["episodes"])') episodes"
if [[ -n $DR_STA ]]; then
  DRB="{\"id\":\"draft\",\"display_name\":\"Draft\",\"conditions\":[{\"input\":{\"kind\":\"dr\",\"station\":\"$DR_STA\",\"wave\":\"body\"},\"measure\":\"max\",\"window_h\":6,\"op\":\">\",\"value\":1}]}"
  call "$VIEWER" POST "$ALARMS/criteria-backtest" "{\"volcano\":\"$VOLCANO\",\"rule\":$DRB,\"start\":\"$(iso -24)\"}"; expect 200 "body-wave DR back-test"
  call "$VIEWER" POST "$ALARMS/criteria-backtest" "{\"volcano\":\"$VOLCANO\",\"rule\":${DRB/body/p}}"; expect 400 "an unknown DR wave"
  pass "body-wave DR (DR.UXB at $DR_STA) back-tested; an unknown wave refused"
fi

criteria
RULES_FROM=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("version", 0))' "$W/criteria")
call "$ADMIN" PUT "$ALARMS/criteria/$VOLCANO" '{"version":0,"doc":{"rules":[{"id":"Bad Id"}]}}'; [[ $CODE == 400 || $CODE == 409 ]] || fail "a bad rule was accepted ($CODE)"
call "$ADMIN" PUT "$ALARMS/criteria/$VOLCANO" "$(rules_doc add)"; expect 200 "save the rule"
NEW=$(json 'd["version"]')
call "$VIEWER" GET "$ALARMS/criteria/$VOLCANO/history"; expect 200 "history"
[[ $(json "max(v['version'] for v in d['versions']) == $NEW") == True ]] || fail "history"
pass "the rule is saved as version $NEW with history"

deadline=$((SECONDS + WAIT_S))
while :; do
  call "$BOARD" GET "$ALARMS/alarms?state=all&source=criteria&limit=200"; expect 200 "board"
  [[ $(json "any(a['dedup_key'] == 'criteria:$VOLCANO.$RULE_ID' and a['state'] in ('raised', 'acknowledged') for a in d['alarms'])") == True ]] && break
  ((SECONDS < deadline)) || fail "the rule raised no alarm within ${WAIT_S}s"
  sleep 5
done
call "$VIEWER" GET "$ALARMS/criteria-state?volcano=$VOLCANO"; expect 200 "rule state"
[[ $(json "any(r['rule']['id'] == '$RULE_ID' and r['firing'] and r['last_fired_at'] for r in d['rules'])") == True ]] || fail "rule state with its last firing"
pass "the rule fires and its alarm stands on the board under the criteria source"

if [[ $RULES_FROM -gt 0 ]]; then
  call "$ADMIN" POST "$ALARMS/criteria/$VOLCANO/rollback" "{\"to\":$RULES_FROM,\"version\":$NEW,\"note\":\"e2e-forecast: restore\"}"; expect 200 "roll back the rules"
else
  criteria
  call "$ADMIN" PUT "$ALARMS/criteria/$VOLCANO" "$(rules_doc remove)"; expect 200 "remove the rule"
fi
RULES_FROM=""
deadline=$((SECONDS + WAIT_S))
while :; do
  call "$BOARD" GET "$ALARMS/alarms?state=all&source=criteria&limit=200"; expect 200 "board"
  [[ $(json "any(a['dedup_key'] == 'criteria:$VOLCANO.$RULE_ID' and a['state'] in ('raised', 'acknowledged') for a in d['alarms'])") == False ]] && break
  ((SECONDS < deadline)) || fail "the alarm did not clear within ${WAIT_S}s of removing the rule"
  sleep 5
done
pass "rolling the rules back clears the alarm"

echo "e2e-forecast: $PASSED checks passed"
