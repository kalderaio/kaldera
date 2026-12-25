#!/usr/bin/env bash
# Renews this server's SSH host certificate through OpenBao when less than RENEW_DAYS (default 10) are left. Logs in
# with this server's own AppRole, whose role can sign only this server's names. On any failure the current
# certificate stays in place.
set -euo pipefail
: "${BAO_ADDR:?set BAO_ADDR}" "${HOST_ROLE:?set HOST_ROLE}" "${HOST_PRINCIPALS:?set HOST_PRINCIPALS}"
approle=${HOST_APPROLE_FILE:-/etc/kaldera/host-approle}
key=${HOST_KEY:-/etc/ssh/ssh_host_ed25519_key}
cert=$key-cert.pub
renew_days=${RENEW_DAYS:-10}

fp() { ssh-keygen -l -f "$1" | awk '{print $2}'; }
valid_until() { date -d "$(ssh-keygen -L -f "$1" | sed -n 's/^ *Valid: from .* to //p')" +%s; }
json_field() { grep -o "\"$1\":\"[^\"]*\"" | head -1 | cut -d'"' -f4; }
bao_curl() { curl -fsS --max-time 20 ${BAO_CACERT:+--cacert "$BAO_CACERT"} "$@"; }

if [[ -s $cert ]] && left=$(($(valid_until "$cert") - $(date +%s))) && ((left > renew_days * 86400)); then
  echo "host certificate: $((left / 86400)) days left, not renewed"
  exit 0
fi

role_id=$(sed -n 's/^role_id=//p' "$approle")
secret_id=$(sed -n 's/^secret_id=//p' "$approle")
token=$(printf '{"role_id":"%s","secret_id":"%s"}' "$role_id" "$secret_id" |
  bao_curl -X POST -d @- "$BAO_ADDR/v1/auth/approle/login" | json_field client_token)
[[ -n $token ]] || { echo "host certificate: AppRole login returned no token" >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
printf '{"cert_type":"host","valid_principals":"%s","public_key":"%s"}' "$HOST_PRINCIPALS" "$(cat "$key.pub")" |
  bao_curl -H "X-Vault-Token: $token" -X POST -d @- "$BAO_ADDR/v1/ssh-host-signer/sign/$HOST_ROLE" |
  json_field signed_key | sed 's/\\n$//' >"$tmp/cert"
ssh-keygen -L -f "$tmp/cert" | grep -q 'host certificate' || { echo "host certificate: none returned" >&2; exit 1; }
[[ $(fp "$tmp/cert") == $(fp "$key.pub") ]] || { echo "host certificate: for another key" >&2; exit 1; }

staged=$(mktemp "$cert.XXXXXX")
cp "$tmp/cert" "$staged"
chmod 0644 "$staged"
mv -f "$staged" "$cert"
${SSHD_RELOAD:-systemctl try-reload-or-restart ssh.service}
echo "host certificate renewed: $(ssh-keygen -L -f "$cert" | sed -n 's/^ *Valid: //p')"
