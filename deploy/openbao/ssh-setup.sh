#!/bin/sh
# OpenBao SSH certificate authorities for remote access. Idempotent: safe to run again after a change here; existing
# CA keys are never replaced. Needs the bao CLI, BAO_ADDR and a token allowed to manage mounts, policies and auth.
#
#   ssh-setup.sh                          configure mounts, roles, policies and the access service's AppRole
#   ssh-setup.sh print-approle            print the AppRole role_id and a new secret_id (stdout only)
#   ssh-setup.sh public-keys              print the client CA public key and the host CA's @cert-authority line
#   ssh-setup.sh sign-host <pub> <names>  sign a server's host public key for comma-separated host names
#   ssh-setup.sh enrol-host <id> <names>  a role, policy and AppRole that can sign only that server's names, for its
#                                         renewal timer; prints its role_id and a new secret_id (stdout only)
#
# Settings (environment):
#   SSH_HOST_DOMAINS      domains the servers' names are under, comma-separated (e.g. office.example.lan,ts.example.lan)
#   SSH_HOST_CERT_TTL     host certificate validity (default 720h)
#   APPROLE_SECRET_ID_TTL lifetime of each AppRole secret_id (default 720h; rotate before it ends)
#   APPROLE_BOUND_CIDRS   optional comma-separated CIDRs the access service logs in from
#   HOST_BOUND_CIDRS      optional, for enrol-host: the addresses that server logs in from
set -eu

: "${BAO_ADDR:?set BAO_ADDR}"
CLIENT=ssh-client-signer
HOST=ssh-host-signer
HOST_ROLE=platform-host

die() { echo "ssh-setup: $*" >&2; exit 1; }

enable_mount() {
  if bao secrets list | grep -q "^$1/ "; then return; fi
  bao secrets enable -path="$1" -description="$2" ssh >/dev/null
  echo "enabled $1"
}

ensure_ca() {
  if bao read -field=public_key "$1/config/ca" >/dev/null 2>&1; then
    echo "$1: CA exists, kept"
    return
  fi
  bao write "$1/config/ca" generate_signing_key=true key_type=ed25519 >/dev/null
  echo "$1: generated Ed25519 CA"
}

setup() {
  : "${SSH_HOST_DOMAINS:?set SSH_HOST_DOMAINS (the domains the servers are named under)}"
  enable_mount "$CLIENT" "SSH client certificates for platform administrators"
  enable_mount "$HOST" "SSH host certificates for platform servers"
  ensure_ca "$CLIENT"
  ensure_ca "$HOST"

  # The caller sets key_id; key_id_format only applies when one is missing, and makes that visible in the logs.
  bao write "$CLIENT/roles/platform-admin" - >/dev/null <<JSON
{
  "key_type": "ca",
  "allow_user_certificates": true,
  "allow_host_certificates": false,
  "allowed_users": "kaladmin",
  "default_user": "kaladmin",
  "allow_empty_principals": false,
  "ttl": "1h",
  "max_ttl": "8h",
  "allowed_extensions": "permit-pty,permit-port-forwarding",
  "default_extensions": { "permit-pty": "" },
  "allowed_critical_options": "",
  "algorithm_signer": "default",
  "allowed_user_key_lengths": { "ed25519": [0] },
  "allow_user_key_ids": true,
  "key_id_format": "no-key-id {{role_name}} {{public_key_hash}}"
}
JSON
  echo "$CLIENT/roles/platform-admin written"

  # Station sessions: the same CA, the stations' one account, at most the longest session.
  bao write "$CLIENT/roles/station-admin" - >/dev/null <<JSON
{
  "key_type": "ca",
  "allow_user_certificates": true,
  "allow_host_certificates": false,
  "allowed_users": "kalstation",
  "default_user": "kalstation",
  "allow_empty_principals": false,
  "ttl": "30m",
  "max_ttl": "2h",
  "allowed_extensions": "permit-pty,permit-port-forwarding",
  "default_extensions": { "permit-pty": "" },
  "allowed_critical_options": "",
  "algorithm_signer": "default",
  "allowed_user_key_lengths": { "ed25519": [0] },
  "allow_user_key_ids": true,
  "key_id_format": "no-key-id {{role_name}} {{public_key_hash}}"
}
JSON
  echo "$CLIENT/roles/station-admin written"

  bao write "$HOST/roles/$HOST_ROLE" - >/dev/null <<JSON
{
  "key_type": "ca",
  "allow_host_certificates": true,
  "allow_user_certificates": false,
  "allowed_domains": "$SSH_HOST_DOMAINS",
  "allow_subdomains": true,
  "allow_bare_domains": false,
  "ttl": "${SSH_HOST_CERT_TTL:-720h}",
  "max_ttl": "2160h",
  "key_id_format": "host {{public_key_hash}}",
  "algorithm_signer": "default",
  "allowed_user_key_lengths": { "ed25519": [0] }
}
JSON
  echo "$HOST/roles/$HOST_ROLE written"

  bao policy write access-service - >/dev/null <<HCL
path "$CLIENT/sign/platform-admin" {
  capabilities = ["update"]
}
path "$CLIENT/sign/station-admin" {
  capabilities = ["update"]
}
path "$CLIENT/config/ca" {
  capabilities = ["read"]
}
path "$HOST/config/ca" {
  capabilities = ["read"]
}
HCL
  # For short operator tokens that sign host keys when a server is prepared.
  bao policy write ssh-host-sign - >/dev/null <<HCL
path "$HOST/sign/$HOST_ROLE" {
  capabilities = ["update"]
}
HCL
  echo "policies access-service, ssh-host-sign written"

  if ! bao auth list | grep -q '^approle/ '; then
    bao auth enable approle >/dev/null
    echo "enabled auth approle"
  fi
  bao write auth/approle/role/access-service \
    token_policies=access-service \
    token_ttl=15m token_max_ttl=1h \
    secret_id_ttl="${APPROLE_SECRET_ID_TTL:-720h}" \
    secret_id_bound_cidrs="${APPROLE_BOUND_CIDRS:-}" \
    token_bound_cidrs="${APPROLE_BOUND_CIDRS:-}" >/dev/null
  echo "auth/approle/role/access-service written"
}

case "${1:-setup}" in
  setup) setup ;;
  print-approle)
    echo "role_id=$(bao read -field=role_id auth/approle/role/access-service/role-id)"
    echo "secret_id=$(bao write -f -field=secret_id auth/approle/role/access-service/secret-id)"
    ;;
  public-keys)
    echo "# TrustedUserCAKeys (/etc/ssh/trusted-user-ca.pub)"
    bao read -field=public_key "$CLIENT/config/ca"
    echo
    echo "# known_hosts"
    patterns=$(printf '%s' "${SSH_HOST_DOMAINS:?set SSH_HOST_DOMAINS}" | sed 's/^/*./; s/,/,*./g')
    echo "@cert-authority $patterns $(bao read -field=public_key "$HOST/config/ca")"
    ;;
  sign-host)
    [ $# -eq 3 ] || die "usage: ssh-setup.sh sign-host <host key .pub> <name,name>"
    bao write -field=signed_key "$HOST/sign/$HOST_ROLE" cert_type=host valid_principals="$3" public_key=- <"$2"
    ;;
  enrol-host)
    [ $# -eq 3 ] || die "usage: ssh-setup.sh enrol-host <server id> <name,name>"
    printf '%s' "$2" | grep -Eq '^[a-z0-9][a-z0-9-]{0,62}$' || die "server id: lower-case letters, digits and -"
    bao write "$HOST/roles/host-$2" - >/dev/null <<JSON
{
  "key_type": "ca",
  "allow_host_certificates": true,
  "allow_user_certificates": false,
  "allowed_domains": "$3",
  "allow_bare_domains": true,
  "allow_subdomains": false,
  "ttl": "${SSH_HOST_CERT_TTL:-720h}",
  "max_ttl": "2160h",
  "key_id_format": "host $2 {{public_key_hash}}",
  "algorithm_signer": "default",
  "allowed_user_key_lengths": { "ed25519": [0] }
}
JSON
    bao policy write "ssh-host-$2" - >/dev/null <<HCL
path "$HOST/sign/host-$2" {
  capabilities = ["update"]
}
HCL
    bao write "auth/approle/role/ssh-host-$2" token_policies="ssh-host-$2" token_ttl=5m token_max_ttl=10m \
      token_num_uses=2 secret_id_ttl=0 secret_id_bound_cidrs="${HOST_BOUND_CIDRS:-}" \
      token_bound_cidrs="${HOST_BOUND_CIDRS:-}" >/dev/null
    echo "role_id=$(bao read -field=role_id "auth/approle/role/ssh-host-$2/role-id")"
    echo "secret_id=$(bao write -f -field=secret_id "auth/approle/role/ssh-host-$2/secret-id")"
    ;;
  *) die "unknown command $1" ;;
esac
