#!/usr/bin/env bash
# Copies a device certificate issued by cert-manager to its gateway host, atomically.
#
#   scripts/pki/export-device-cert.sh gw-obs1-a gateway-a.office.lan
#
# Run it after issuance and on each renewal (cert-manager renews 30 days before expiry; a CronJob or the on-call
# runbook triggers this). The gateway reads the new files at its next TLS handshake: no restart.
set -euo pipefail
id=${1:?device id, e.g. gw-obs1-a}
host=${2:?gateway host}
ns=${NAMESPACE:-kaldera-platform}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
kubectl -n "$ns" get secret "device-$id" -o jsonpath='{.data.tls\.crt}' | base64 -d >"$tmp/$id.crt"
kubectl -n "$ns" get secret "device-$id" -o jsonpath='{.data.tls\.key}' | base64 -d >"$tmp/$id.key"
kubectl -n "$ns" get secret kaldera-device-ca -o jsonpath='{.data.ca\.crt}' | base64 -d >"$tmp/region-ca.pem"
openssl x509 -in "$tmp/$id.crt" -noout -ext subjectAltName | grep -q "spiffe://kaldera/device/$id" \
  || { echo "certificate does not carry device ID $id" >&2; exit 1; }
openssl x509 -in "$tmp/$id.crt" -noout -enddate
# Install key first, then certificate: the gateway reloads when either changes and keeps the old pair if they
# do not match yet.
scp -q "$tmp/$id.key" "$host:/etc/kaldera/pki/.$id.key.new"
scp -q "$tmp/$id.crt" "$host:/etc/kaldera/pki/.$id.crt.new"
scp -q "$tmp/region-ca.pem" "$host:/etc/kaldera/pki/.region-ca.pem.new"
ssh "$host" "set -e; cd /etc/kaldera/pki; chmod 0600 .$id.key.new; mv .region-ca.pem.new region-ca.pem; mv .$id.key.new $id.key; mv .$id.crt.new $id.crt"
echo "installed $id on $host"
