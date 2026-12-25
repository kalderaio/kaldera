#!/usr/bin/env bash
# Replaces sshd's RevokedKeys with the access service's current list. The list is either a binary OpenSSH KRL or a
# KRL specification (lines "id: <key id>", "serial: <n>", "key: <public key>", "sha256: <fingerprint>"), which is
# compiled here against the trusted client CA. On any failure, or 304 to the stored ETag, the previous list stays.
set -euo pipefail
: "${ACCESS_URL:?set ACCESS_URL}"
dest=${REVOKED_KEYS:-/etc/ssh/revoked_keys}
ca=${USER_CA:-/etc/ssh/trusted-user-ca.pub}
etag_file=$dest.etag

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

curl_args=(-fsS --max-time 20 --retry 2 -o "$tmp/body" -D "$tmp/headers" -w '%{http_code}')
[[ -n ${ACCESS_CA_FILE:-} ]] && curl_args+=(--cacert "$ACCESS_CA_FILE")
if [[ -n ${ACCESS_TOKEN_FILE:-} ]]; then
  curl_args+=(-H "Authorization: Bearer $(cat "$ACCESS_TOKEN_FILE")")
fi
if [[ -s $etag_file && -f $dest ]]; then
  curl_args+=(-H "If-None-Match: $(cat "$etag_file")")
fi
status=$(curl "${curl_args[@]}" "${ACCESS_URL%/}/v1/access/revoked-keys")
if [[ $status == 304 ]]; then
  echo "revoked-keys: unchanged"
  exit 0
fi
[[ $status == 200 ]] || { echo "revoked-keys: status $status, keeping the old list" >&2; exit 1; }

if [[ $(head -c 6 "$tmp/body") == SSHKRL ]]; then
  cp "$tmp/body" "$tmp/krl"
else
  grep -vE '^[[:space:]]*(#|$)' "$tmp/body" >"$tmp/spec" || true
  if grep -qvE '^(id|serial|key|sha1|sha256|hash):' "$tmp/spec"; then
    echo "revoked-keys: unexpected line in the list, keeping the old one" >&2
    exit 1
  fi
  ssh-keygen -q -k -f "$tmp/krl" -s "$ca" "$tmp/spec"
fi
ssh-keygen -Q -l -f "$tmp/krl" >/dev/null

staged=$(mktemp "$dest.XXXXXX")
cp "$tmp/krl" "$staged"
chmod 0644 "$staged"
mv -f "$staged" "$dest"
etag=$(sed -n 's/^[Ee][Tt][Aa][Gg]: *//p' "$tmp/headers" | tr -d '\r' | tail -1)
if [[ -n $etag ]]; then
  printf '%s\n' "$etag" >"$tmp/etag"
  mv -f "$tmp/etag" "$etag_file"
else
  rm -f "$etag_file"
fi
echo "revoked-keys: updated"
