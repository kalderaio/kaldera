#!/usr/bin/env bash
# Development PKI for device mTLS: a region CA that signs service certificates, a device CA that signs
# gateway and agent certificates, a server certificate for localhost, and one client certificate per device ID given.
# Production certificates come from cert-manager (deploy/k8s/base/pki); never use these outside development.
#
#   scripts/pki/dev-pki.sh OUT_DIR gw-dev-a gw-dev-b ...
set -euo pipefail
out=${1:?usage: dev-pki.sh OUT_DIR DEVICE_ID...}
shift
mkdir -p "$out"
cd "$out"
ca() { # ca name
  [[ -f $1.pem ]] && return
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj "/CN=kaldera dev $1" \
    -keyout "$1.key" -out "$1.pem" -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
}
leaf() { # leaf name ca extensions
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=$1" -keyout "$1.key" -out "$1.csr" 2>/dev/null
  printf '%s\n' "$3" >"$1.ext"
  openssl x509 -req -in "$1.csr" -CA "$2.pem" -CAkey "$2.key" -CAcreateserial -days 7 -extfile "$1.ext" -out "$1.crt" 2>/dev/null
  rm -f "$1.csr" "$1.ext"
}
ca region
ca devices
leaf server region "subjectAltName=DNS:localhost,IP:127.0.0.1
extendedKeyUsage=serverAuth
keyUsage=critical,digitalSignature"
for id in "$@"; do
  leaf "$id" devices "subjectAltName=URI:spiffe://kaldera/device/$id
extendedKeyUsage=clientAuth
keyUsage=critical,digitalSignature"
done
echo "$out: region.pem devices.pem server.crt/key ${*/%/.crt}"
