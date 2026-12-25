#!/usr/bin/env bash
# Prepares a station's SSH server for remote access through the agent (run as root, Debian-like). Idempotent.
#   SSH_USER_CA_FILE  the client CA public key (Ed25519) that signs engineers' certificates. Without it the sshd
#                     settings are left as they are, so the station cannot be locked out; run again with it.
#   STATION_SUDO=1    gives kalstation passwordless sudo (default: none; removed again when unset)
#   ACCESS_URL        the access service, for the revocation list (ACCESS_TOKEN_FILE, ACCESS_CA_FILE optional), with
#                     the same fetcher and timer as the servers
# The agent reaches sshd on 127.0.0.1:22 once AGENT_REMOTE_ACCESS=on is set in /etc/kaldera/agent.env.
set -euo pipefail
here=$(dirname "$0")
ra="$here/../cluster/remote-access"

[[ $(id -u) == 0 ]] || { echo "run as root" >&2; exit 1; }
command -v sshd >/dev/null || { apt-get update -qq && apt-get install -y -qq openssh-server; }

id kalstation >/dev/null 2>&1 || useradd -m -s /bin/bash -c "remote access to this station" kalstation
usermod -p '*' kalstation
if [[ ${STATION_SUDO:-} == 1 ]]; then
  sudoers=$(mktemp)
  echo 'kalstation ALL=(ALL) NOPASSWD:ALL' >"$sudoers"
  visudo -cqf "$sudoers"
  install -m 0440 "$sudoers" /etc/sudoers.d/kalstation
  rm -f "$sudoers"
else
  rm -f /etc/sudoers.d/kalstation
fi
install -d -m 0755 /etc/ssh/auth_principals
echo kalstation >/etc/ssh/auth_principals/kalstation
chmod 0644 /etc/ssh/auth_principals/kalstation
[[ -f /etc/ssh/revoked_keys ]] || ssh-keygen -q -k -f /etc/ssh/revoked_keys
[[ -f /etc/ssh/ssh_host_ed25519_key ]] || ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key

if [[ -n ${SSH_USER_CA_FILE:-} ]]; then
  ssh-keygen -l -f "$SSH_USER_CA_FILE" | grep -q '(ED25519)$' ||
    { echo "the client CA is not one Ed25519 public key" >&2; exit 1; }
  install -m 0644 "$SSH_USER_CA_FILE" /etc/ssh/trusted-user-ca.pub
fi

if [[ -s /etc/ssh/trusted-user-ca.pub ]]; then
  install -d -m 0755 /etc/ssh/sshd_config.d
  grep -qE '^\s*Include\s+/etc/ssh/sshd_config.d/' /etc/ssh/sshd_config ||
    { echo "sshd_config does not include /etc/ssh/sshd_config.d; add it and rerun" >&2; exit 1; }
  install -m 0644 "$here/sshd-kaldera-station.conf" /etc/ssh/sshd_config.d/kaldera.conf
  sshd -t || { rm -f /etc/ssh/sshd_config.d/kaldera.conf; echo "sshd rejected the settings, removed" >&2; exit 1; }
  effective=$(sshd -T)
  for want in "passwordauthentication no" "kbdinteractiveauthentication no" "permitrootlogin no" \
    "authorizedkeysfile none" "allowusers kalstation" "trustedusercakeys /etc/ssh/trusted-user-ca.pub" \
    "revokedkeys /etc/ssh/revoked_keys" "loglevel VERBOSE"; do
    grep -qx "$want" <<<"$effective" || {
      rm -f /etc/ssh/sshd_config.d/kaldera.conf
      echo "sshd: '$want' is overridden (an earlier file in /etc/ssh/sshd_config.d or sshd_config); fix it and rerun" >&2
      exit 1
    }
  done
  listen=$(grep '^listenaddress ' <<<"$effective" | sort -u)
  [[ $listen == "listenaddress 127.0.0.1:22" ]] || {
    rm -f /etc/ssh/sshd_config.d/kaldera.conf
    echo "sshd also listens elsewhere ($(tr '\n' ' ' <<<"$listen")); remove the other ListenAddress and rerun" >&2
    exit 1
  }
  # With socket activation (newer Ubuntu) the socket, not sshd, holds the listening address.
  if systemctl is-enabled --quiet ssh.socket 2>/dev/null; then
    systemctl daemon-reload
    systemctl restart ssh.socket
  fi
  systemctl enable ssh.service 2>/dev/null || true
  systemctl try-reload-or-restart ssh.service
  echo "sshd: certificates for kalstation only, on 127.0.0.1:22"
else
  echo "sshd: no client CA yet (SSH_USER_CA_FILE), settings not changed"
fi

if [[ -n ${ACCESS_URL:-} ]]; then
  [[ -f $ra/fetch-revoked-keys.sh ]] || { echo "missing $ra/fetch-revoked-keys.sh" >&2; exit 1; }
  install -d -m 0755 /etc/kaldera /usr/local/lib/kaldera
  install -m 0755 "$ra/fetch-revoked-keys.sh" /usr/local/lib/kaldera/fetch-revoked-keys.sh
  install -m 0644 "$ra/kaldera-revoked-keys.service" "$ra/kaldera-revoked-keys.timer" /etc/systemd/system/
  umask 077
  printf 'ACCESS_URL=%s\nACCESS_TOKEN_FILE=%s\nACCESS_CA_FILE=%s\n' \
    "$ACCESS_URL" "${ACCESS_TOKEN_FILE:-}" "${ACCESS_CA_FILE:-}" >/etc/kaldera/remote-access.env
  umask 022
  systemctl daemon-reload
  systemctl enable --now kaldera-revoked-keys.timer
  systemctl start kaldera-revoked-keys.service || echo "revocation list: first fetch failed, the timer retries"
fi

echo "station prepared: $(hostname)"
