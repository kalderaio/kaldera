#!/usr/bin/env bash
# Prepares one office server for kubeadm (run as root on each node, after the OS install). Idempotent.
# Air-gapped: packages come from the internal mirror configured in the OS; images from Harbor (containerd hosts.toml).
set -euo pipefail
harbor=${HARBOR:-harbor.local}

# Time: seismic sample times are only as good as the servers' clocks for anything the servers stamp (Kafka arrival,
# latency, QC). chrony against the office GNSS time server, never the public internet.
cat >/etc/chrony/conf.d/kaldera.conf <<CONF
server ${NTP_SERVER:-ntp.office.kaldera.lan} iburst prefer
makestep 1.0 3
CONF
systemctl restart chrony

# Kernel settings for Kubernetes networking and Ceph.
cat >/etc/modules-load.d/k8s.conf <<CONF
overlay
br_netfilter
rbd
CONF
modprobe overlay br_netfilter rbd
cat >/etc/sysctl.d/90-k8s.conf <<CONF
net.bridge.bridge-nf-call-iptables = 1
net.bridge.bridge-nf-call-ip6tables = 1
net.ipv4.ip_forward = 1
vm.max_map_count = 262144
fs.inotify.max_user_instances = 8192
CONF
sysctl --system >/dev/null
swapoff -a
sed -i '/\sswap\s/s/^/#/' /etc/fstab

# containerd pulls every image through Harbor (proxy-cache projects per upstream registry, deploy/mirror).
mkdir -p /etc/containerd
containerd config default | sed 's/SystemdCgroup = false/SystemdCgroup = true/' >/etc/containerd/config.toml
sed -i 's#config_path = ""#config_path = "/etc/containerd/certs.d"#' /etc/containerd/config.toml
for upstream in docker.io quay.io ghcr.io registry.k8s.io gcr.io; do
  mkdir -p "/etc/containerd/certs.d/$upstream"
  cat >"/etc/containerd/certs.d/$upstream/hosts.toml" <<CONF
server = "https://$upstream"
[host."https://$harbor/v2/mirror-$upstream"]
  capabilities = ["pull", "resolve"]
  override_path = true
CONF
done
systemctl restart containerd

install -m 0644 "$(dirname "$0")/audit-policy.yaml" /etc/kubernetes/audit-policy.yaml 2>/dev/null || {
  mkdir -p /etc/kubernetes && install -m 0644 "$(dirname "$0")/audit-policy.yaml" /etc/kubernetes/audit-policy.yaml; }

# Remote access: one SSH account, kaladmin, reached with short-lived certificates only, over the private network.
# Each input is optional; a step without its input is skipped, so run the script again once OpenBao, the access
# service and Headscale are up:
#   SSH_USER_CA_FILE      client CA public key, or BAO_ADDR to fetch it (BAO_CACERT for OpenBao's TLS CA)
#   SSH_HOST_CERT_FILE    this server's host certificate, or BAO_ADDR and BAO_TOKEN to sign it here, for the names in
#                         SSH_HOST_PRINCIPALS (default: hostname -f)
#   SSH_HOST_APPROLE_FILE this server's AppRole (ssh-setup.sh enrol-host <SSH_HOST_ID> <names>) with BAO_ADDR: a daily
#                         timer renews the host certificate when under 10 days are left (the file is moved into place)
#   ACCESS_URL            the access service, for the revocation list (ACCESS_TOKEN_FILE, ACCESS_CA_FILE optional)
#   HEADSCALE_URL         the private network's login server, with TAILSCALE_AUTHKEY_FILE (deleted once used)
ra="$(dirname "$0")/remote-access"
bao_curl() { curl -fsS --max-time 20 ${BAO_CACERT:+--cacert "$BAO_CACERT"} "$@"; }
key_fp() { ssh-keygen -l -f "$1" | awk '{print $2}'; }

id kaladmin >/dev/null 2>&1 || useradd -m -s /bin/bash -c "platform administrator" kaladmin
usermod -p '*' kaladmin
sudoers=$(mktemp)
echo 'kaladmin ALL=(ALL) NOPASSWD:ALL' >"$sudoers"
visudo -cqf "$sudoers"
install -m 0440 "$sudoers" /etc/sudoers.d/kaladmin
rm -f "$sudoers"
install -d -m 0755 /etc/ssh/auth_principals
echo kaladmin >/etc/ssh/auth_principals/kaladmin
chmod 0644 /etc/ssh/auth_principals/kaladmin
[[ -f /etc/ssh/revoked_keys ]] || ssh-keygen -q -k -f /etc/ssh/revoked_keys
[[ -f /etc/ssh/ssh_host_ed25519_key ]] || ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key

ca=$(mktemp)
if [[ -n ${SSH_USER_CA_FILE:-} ]]; then
  cp "$SSH_USER_CA_FILE" "$ca"
elif [[ -n ${BAO_ADDR:-} ]]; then
  bao_curl "$BAO_ADDR/v1/ssh-client-signer/public_key" >"$ca"
fi
if [[ -s $ca ]]; then
  ssh-keygen -l -f "$ca" | grep -q '(ED25519)$' || { echo "the client CA is not one Ed25519 public key" >&2; exit 1; }
  install -m 0644 "$ca" /etc/ssh/trusted-user-ca.pub
fi
rm -f "$ca"

cert=$(mktemp)
if [[ -n ${SSH_HOST_CERT_FILE:-} ]]; then
  cp "$SSH_HOST_CERT_FILE" "$cert"
elif [[ -n ${BAO_ADDR:-} && -n ${BAO_TOKEN:-} ]]; then
  body=$(printf '{"cert_type":"host","valid_principals":"%s","public_key":"%s"}' \
    "${SSH_HOST_PRINCIPALS:-$(hostname -f)}" "$(cat /etc/ssh/ssh_host_ed25519_key.pub)")
  bao_curl -H "X-Vault-Token: $BAO_TOKEN" -X POST -d "$body" "$BAO_ADDR/v1/ssh-host-signer/sign/platform-host" |
    grep -o '"signed_key":"[^"]*"' | cut -d'"' -f4 | sed 's/\\n$//' >"$cert"
fi
if [[ -s $cert ]]; then
  ssh-keygen -L -f "$cert" | grep -q 'host certificate' || { echo "not a host certificate" >&2; exit 1; }
  [[ $(key_fp "$cert") == $(key_fp /etc/ssh/ssh_host_ed25519_key.pub) ]] ||
    { echo "the host certificate is for another key than /etc/ssh/ssh_host_ed25519_key" >&2; exit 1; }
  install -m 0644 "$cert" /etc/ssh/ssh_host_ed25519_key-cert.pub
  ssh-keygen -L -f /etc/ssh/ssh_host_ed25519_key-cert.pub | sed -n 's/^ *Valid: /host certificate valid /p'
fi
rm -f "$cert"

if [[ -n ${SSH_HOST_APPROLE_FILE:-} ]]; then
  : "${BAO_ADDR:?SSH_HOST_APPROLE_FILE needs BAO_ADDR}"
  install -d -m 0755 /etc/kaldera /usr/local/lib/kaldera
  install -m 0600 "$SSH_HOST_APPROLE_FILE" /etc/kaldera/host-approle
  bao_ca=
  if [[ -n ${BAO_CACERT:-} ]]; then
    install -m 0644 "$BAO_CACERT" /etc/kaldera/openbao-ca.crt
    bao_ca=/etc/kaldera/openbao-ca.crt
  fi
  printf 'BAO_ADDR=%s\nBAO_CACERT=%s\nHOST_ROLE=host-%s\nHOST_PRINCIPALS=%s\n' "$BAO_ADDR" "$bao_ca" \
    "${SSH_HOST_ID:-$(hostname -s)}" "${SSH_HOST_PRINCIPALS:-$(hostname -f)}" >/etc/kaldera/host-cert.env
  install -m 0755 "$ra/renew-host-cert.sh" /usr/local/lib/kaldera/renew-host-cert.sh
  install -m 0644 "$ra/kaldera-host-cert.service" "$ra/kaldera-host-cert.timer" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now kaldera-host-cert.timer
  systemctl start kaldera-host-cert.service || echo "host certificate: renewal failed, see journalctl -u kaldera-host-cert"
  rm -f "$SSH_HOST_APPROLE_FILE"
fi

# The sshd settings go in only once a client CA is installed, so the server cannot be locked out by this script.
# Break-glass is the local console (or the server's out-of-band console): sshd settings do not apply there.
if [[ -s /etc/ssh/trusted-user-ca.pub ]]; then
  install -m 0644 "$ra/sshd-kaldera.conf" /etc/ssh/sshd_config.d/kaldera.conf
  sshd -t || { rm -f /etc/ssh/sshd_config.d/kaldera.conf; echo "sshd rejected the settings, removed" >&2; exit 1; }
  effective=$(sshd -T)
  for want in "passwordauthentication no" "kbdinteractiveauthentication no" "permitrootlogin no" \
    "authorizedkeysfile none" "allowusers kaladmin" "trustedusercakeys /etc/ssh/trusted-user-ca.pub"; do
    grep -qx "$want" <<<"$effective" || {
      rm -f /etc/ssh/sshd_config.d/kaldera.conf
      echo "sshd: '$want' is overridden (an earlier file in /etc/ssh/sshd_config.d or sshd_config); fix it and rerun" >&2
      exit 1
    }
  done
  systemctl try-reload-or-restart ssh.service
  echo "sshd: certificates for kaladmin only"
else
  echo "sshd: no client CA yet (SSH_USER_CA_FILE or BAO_ADDR), settings not changed"
fi

if [[ -n ${ACCESS_URL:-} ]]; then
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

if [[ -n ${HEADSCALE_URL:-} ]]; then
  command -v tailscale >/dev/null || { apt-get update -qq && apt-get install -y -qq tailscale; }
  systemctl enable --now tailscaled
  if tailscale status >/dev/null 2>&1; then
    echo "private network: already joined"
  else
    : "${TAILSCALE_AUTHKEY_FILE:?set TAILSCALE_AUTHKEY_FILE to a pre-auth key from Headscale}"
    tailscale up --login-server "$HEADSCALE_URL" --auth-key "file:$TAILSCALE_AUTHKEY_FILE" \
      --advertise-tags tag:server --ssh=false --accept-dns=false --accept-routes=false --hostname "$(hostname -s)"
    rm -f "$TAILSCALE_AUTHKEY_FILE"
    echo "private network: joined as $(tailscale ip -4)"
  fi
fi

echo "node prepared: $(hostname)"
