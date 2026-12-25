#!/usr/bin/env bash
# Site data bundle end to end, against the running demo (scripts/local/demo.sh up), through the console's proxy with
# the administrator's sign-in with a second factor: every area exports to a bundle that passes validation and holds no
# credentials; importing it again changes nothing; an edited bundle shows its additions and changes in a dry run,
# writes nothing until -apply, applies them through the services, and the original bundle puts the changed setting
# back; coordinates are withheld on request and refused to someone without the precise-location permission. The
# organisation it adds is removed at the end.
set -euo pipefail
cd "$(dirname "$0")/../.."
BASE=${CONSOLE_URL:-http://localhost:5173}
W=$(mktemp -d /tmp/kalsite.XXXX)
RUN=$RANDOM PASSED=0 ADMIN="" ORG="E2E site data $RUN"

fail() { echo "FAIL: $*" >&2; [[ -s $W/out ]] && { echo "--- last output:" >&2; head -c 3000 "$W/out" >&2; echo >&2; }; exit 1; }
pass() { echo "PASS: $*"; PASSED=$((PASSED + 1)); }

session() {
  scripts/local/mfa-signin.py "$BASE/api/iam" -d "{\"email\":\"$1\",\"password\":\"$2\"}" |
    python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' || fail "sign-in of $1"
}
sd() { # sd <token file> <args...> -> output in $W/out, status in $RC
  local tf=$1
  shift
  set +e
  SITEDATA_URL=$BASE SITEDATA_TOKEN_FILE=$tf "$W/sitedata" "$@" >"$W/out" 2>&1
  RC=$?
  set -e
}
counts() { # counts <json plan file> -> "add change blocked" over every area
  python3 -c '
import json, sys
d = json.load(open(sys.argv[1]))
n = {"add": 0, "change": 0, "blocked": 0}
for a in d["areas"]:
    for it in a["items"]:
        if it["action"] in n:
            n[it["action"]] += 1
print(n["add"], n["change"], n["blocked"])' "$1"
}

cleanup() {
  set +e
  if [[ -n $ADMIN ]]; then
    curl -s -H "Authorization: Bearer $ADMIN" "$BASE/api/broadcast/v1/organisations" |
      python3 -c 'import json,sys; [print(o["id"]) for o in json.load(sys.stdin)["organisations"] if o["display_name"]==sys.argv[1]]' "$ORG" |
      while read -r id; do curl -s -o /dev/null -X DELETE -H "Authorization: Bearer $ADMIN" "$BASE/api/broadcast/v1/organisations/$id"; done
  fi
  rm -rf "$W"
}
trap cleanup EXIT

python3 -c 'import yaml' 2>/dev/null || fail "this script edits bundles with PyYAML (pip install pyyaml)"
for svc in iam events alarms broadcast aviation lahar gas thermal deformation infrasound; do
  [[ $(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/$svc/readyz") == 200 ]] || fail "the $svc service is not ready behind the console"
done
(cd platform && go build -o "$W/sitedata" ./cmd/sitedata) || fail "build sitedata"
umask 077
ADMIN=$(session admin@kaldera.local dev-admin-password-123)
printf '%s' "$ADMIN" >"$W/admin.token"
printf '%s' "$(session viewer@kaldera.local dev-viewer-password-123)" >"$W/viewer.token"
pass "the services are ready and the administrator signed in with a second factor"

# --- Export and validate
sd "$W/admin.token" export "$W/site"
[[ $RC == 0 ]] || fail "export: $RC"
for a in platform volcanoes criteria alert-routing deformation infrasound thermal people oncall broadcast aviation lahar gas; do
  [[ -s $W/site/$a.yaml ]] || fail "the bundle has no $a.yaml"
done
grep -q '^format: kaldera.sitedata/v1' "$W/site/bundle.yaml" || fail "bundle.yaml has no format"
grep -q '^locations: included' "$W/site/lahar.yaml" || fail "lahar.yaml does not mark its coordinates"
sd "$W/admin.token" validate "$W/site"
[[ $RC == 0 ]] || fail "the exported bundle is not valid"
if grep -rqiE '^\s*-?\s*(password|smtp_password|bot_token|access_token|api_key|token):' "$W/site"; then
  fail "the bundle holds a credential field"
fi
grep -rqF "$(head -c 24 "$W/admin.token")" "$W/site" && fail "the bundle holds the token"
pass "every area exported to a valid bundle without credentials"

# --- Importing the export changes nothing
sd "$W/admin.token" import -json "$W/site"
[[ $RC == 0 ]] || fail "dry run of the export: $RC"
cp "$W/out" "$W/plan.json"
read -r add change blocked < <(counts "$W/plan.json")
[[ $add == 0 && $change == 0 ]] || fail "importing the export would add $add and change $change"
pass "a dry run of the site's own export finds nothing to add or change ($blocked blocked)"

# --- An edited bundle: dry run, apply, and back
cp -R "$W/site" "$W/edited"
python3 - "$W/edited/broadcast.yaml" "$ORG" <<'PY'
import sys, yaml
p, org = sys.argv[1], sys.argv[2]
d = yaml.safe_load(open(p))
d["settings"]["retention_days"] = int(d["settings"]["retention_days"]) + 1
d.setdefault("organisations", []).append({"display_name": org, "type": "other", "region": "E2E"})
yaml.safe_dump(d, open(p, "w"), allow_unicode=True, sort_keys=False)
PY
sd "$W/admin.token" import -areas broadcast -json "$W/edited"
[[ $RC == 0 ]] || fail "dry run of the edited bundle: $RC"
cp "$W/out" "$W/plan.json"
read -r add change _ < <(counts "$W/plan.json")
[[ $add == 1 && $change == 1 ]] || fail "dry run: add $add, change $change; want 1 and 1"
grep -q '"path": "retention_days"' "$W/plan.json" || fail "the dry run does not name retention_days"
curl -s -H "Authorization: Bearer $ADMIN" "$BASE/api/broadcast/v1/organisations" | grep -q "$ORG" && fail "the dry run wrote"
pass "a dry run of an edited bundle shows one addition and one change and writes nothing"

sd "$W/admin.token" import -areas broadcast -apply "$W/edited"
[[ $RC == 0 ]] || fail "apply: $RC"
grep -q "done" "$W/out" || fail "apply reports nothing done"
curl -s -H "Authorization: Bearer $ADMIN" "$BASE/api/broadcast/v1/organisations" | grep -q "$ORG" || fail "the organisation was not created"
sd "$W/admin.token" import -areas broadcast -json "$W/edited"
read -r add change _ < <(counts "$W/out")
[[ $add == 0 && $change == 0 ]] || fail "after apply: add $add, change $change"
pass "apply wrote both through Broadcast, and a second dry run is clean"

sd "$W/admin.token" import -areas broadcast -apply -v "$W/site"
[[ $RC == 0 ]] || fail "re-import of the original: $RC"
grep -q "$ORG" "$W/out" || fail "the added organisation is not reported as kept"
sd "$W/admin.token" import -areas broadcast -json "$W/site"
read -r add change _ < <(counts "$W/out")
[[ $add == 0 && $change == 0 ]] || fail "the original bundle did not put the setting back"
pass "the original bundle put the setting back and kept the organisation it does not name"

# --- Coordinates
sd "$W/viewer.token" export -areas lahar "$W/viewer"
[[ $RC != 0 ]] && grep -q "precise-location" "$W/out" || fail "a viewer exported coordinates"
sd "$W/admin.token" export -areas lahar,gas -withhold-locations "$W/withheld"
[[ $RC == 0 ]] || fail "withheld export: $RC"
grep -q '^locations: withheld' "$W/withheld/lahar.yaml" || fail "lahar.yaml is not marked withheld"
python3 -c '
import sys, yaml
for f in ("lahar", "gas"):
    d = yaml.safe_load(open(sys.argv[1] + "/" + f + ".yaml"))
    for sec in ("gauges", "detectors", "instruments"):
        for r in d.get(sec) or []:
            assert "lon" not in r and "lat" not in r, (f, sec, r)' "$W/withheld" || fail "a withheld export holds coordinates"
sd "$W/admin.token" import -json "$W/withheld"
[[ $RC == 0 ]] || fail "dry run of the withheld bundle: $RC"
read -r add change _ < <(counts "$W/out")
[[ $add == 0 && $change == 0 ]] || fail "a withheld bundle would add $add and change $change"
pass "coordinates are refused to a viewer, withheld on request, and left alone by an import"

# --- Validation refuses a credential
cp -R "$W/site" "$W/secret"
python3 - "$W/secret/broadcast.yaml" <<'PY'
import sys, yaml
d = yaml.safe_load(open(sys.argv[1]))
d["channels"][0]["config"]["smtp_password"] = "not-a-real-password"
yaml.safe_dump(d, open(sys.argv[1], "w"), allow_unicode=True, sort_keys=False)
PY
sd "$W/admin.token" validate "$W/secret"
[[ $RC != 0 ]] && grep -q "credentials are never kept" "$W/out" || fail "validation took a bundle with a credential"
pass "validation refuses a bundle with a credential"

echo "site data: $PASSED passed"
