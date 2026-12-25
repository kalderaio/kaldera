#!/bin/sh
set -eu
[ -f /etc/ssh/ssh_host_ed25519_key ] || ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key
[ -f /etc/ssh/trusted-user-ca.pub ] || : > /etc/ssh/trusted-user-ca.pub
[ -f /etc/ssh/revoked_keys ] || ssh-keygen -q -k -f /etc/ssh/revoked_keys
/usr/sbin/sshd -t
exec /usr/sbin/sshd -D -e
