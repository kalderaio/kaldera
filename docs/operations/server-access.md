# Remote access to servers

Engineers reach servers over a private network (Headscale and the Tailscale client) and log in with SSH
certificates that OpenBao signs for at most 8 hours. There is no other way in over SSH, and the console never opens
a shell: it never sees a private key.

Someone with `remote_access_requester` on the target asks for access on the Remote access page of Identity & access with
their public key, a reason and a
duration. The `access` service signs the certificate through OpenBao with its own AppRole and fixes the principal and
the key ID (the engineer's email and the grant's ID); the requester sets neither. It returns the certificate, the
`@cert-authority` line for the host CA and the `ssh` command, and records the grant (who, target, reason, key
fingerprint, issued, expires). The page lists active grants with their time left and past ones. Revoking a grant puts
its key ID on the revocation list servers fetch every minute. `kaladmin` is one shared account; the person is known
by the certificate's key ID.

**Headscale** runs in `kaldera-remote-access` on a LoadBalancer address (HTTPS 443 and STUN 3478/UDP, relay
built in). Before the first sync, set in `deploy/remote-access/headscale`: `server_url`, `derp.server.ipv4` (the
address other sites reach, forwarded by the router to the LoadBalancer address in `workload.yaml`),
`dns.base_domain`, and the certificate's name. Clients check the TLS certificate against their system store, so
either install the internal CA on servers and engineers' machines or issue it from a CA they trust. Who reaches what
is in `acl.hujson`: `group:platform-admins` reaches `tag:server` and `tag:station` on port 22 only; servers and
stations reach no one. Admin commands run in the pod:

```sh
kubectl -n kaldera-remote-access exec deploy/headscale -- headscale users create alice
kubectl -n kaldera-remote-access exec deploy/headscale -- headscale preauthkeys create --tags tag:server --expiration 1h
```

Add each administrator to `group:platform-admins` as `alice@`. An engineer installs the Tailscale client and runs
`tailscale up --login-server https://<server_url host>`; an admin approves the node with the
`headscale auth register` command the client prints.

**OpenBao** (once, after it is unsealed; run again after any change, it never replaces the CA keys):

```sh
kubectl -n openbao exec -i openbao-0 -- env BAO_TOKEN=<admin token> SSH_HOST_DOMAINS=office.example.lan,ts.example.lan \
  sh -s < deploy/openbao/ssh-setup.sh
kubectl -n openbao exec -i openbao-0 -- env BAO_TOKEN=<admin token> sh -s print-approle < deploy/openbao/ssh-setup.sh
kubectl -n openbao exec -i openbao-0 -- env BAO_TOKEN=<admin token> SSH_HOST_DOMAINS=... sh -s public-keys < deploy/openbao/ssh-setup.sh
```

It creates the mounts `ssh-client-signer` (role `platform-admin`: principal `kaladmin`, Ed25519 keys, 1 hour by
default, 8 at most, `permit-pty` and `permit-port-forwarding`; role `station-admin`: the same CA and rules for
principal `kalstation`, 30 minutes by default, 2 hours at most) and `ssh-host-signer` (role `platform-host`, host names under
`SSH_HOST_DOMAINS`, 30 days), the policy `access-service` (sign as `platform-admin` and `station-admin`, read both CA
public keys) and the AppRole `access-service`. `print-approle` prints the role ID and a new secret ID: put them in OpenBao's
KV at `platform/access-approle` (`role-id`, `secret-id`), never in a file in git. Secret IDs live 30 days (`APPROLE_SECRET_ID_TTL`); make a new
one before then.

**Each server** (`deploy/cluster/prepare-node.sh`, run again once OpenBao, the access service and Headscale are up):

```sh
SSH_USER_CA_FILE=trusted-user-ca.pub SSH_HOST_CERT_FILE=ssh_host_ed25519_key-cert.pub \
ACCESS_URL=https://access.office.example.lan HEADSCALE_URL=https://headscale.office.example.lan \
TAILSCALE_AUTHKEY_FILE=/root/authkey deploy/cluster/prepare-node.sh
```

- The client CA comes from the file, or from `BAO_ADDR` (`/v1/ssh-client-signer/public_key`) when the server
  reaches OpenBao. Until it is installed the sshd settings are left alone.
- The host certificate: sign `/etc/ssh/ssh_host_ed25519_key.pub` with `ssh-setup.sh sign-host <file> <names>` and
  bring the result, or give `BAO_ADDR` and `BAO_TOKEN` (a short token with policy `ssh-host-sign`). It is valid 30
  days. For renewal, give the server its own AppRole: `ssh-setup.sh enrol-host <id> <names>` creates a role that
  can sign only those names (so a compromised server cannot impersonate another) and prints its credentials; pass
  the file as `SSH_HOST_APPROLE_FILE` with `BAO_ADDR` (`SSH_HOST_ID` defaults to `hostname -s`). The timer
  `kaldera-host-cert` checks daily and renews when fewer than 10 days are left. Without it, run the script again
  before the certificate expires.
- sshd (`/etc/ssh/sshd_config.d/kaldera.conf`): user `kaladmin` only, certificates only, no passwords, no root,
  `LogLevel VERBOSE` (the certificate's key ID, the engineer's email and grant, is in the log of every login).
- The revocation list (`/etc/ssh/revoked_keys`) is fetched every minute from `ACCESS_URL/v1/access/revoked-keys`
  (timer `kaldera-revoked-keys`), with `If-None-Match` on the last ETag; a failed fetch keeps the previous list.
- `tailscale` is installed from the package mirror and joins as `tag:server`. The pre-auth key file is deleted once
  used; never commit one.

**Stations** ([remote access to stations](../edge/station-access.md)). An administrator opens a session to one station from its page in the console; the station's
agent joins the private network for that window only and forwards port 22 to the station's own sshd. The access
service needs, in OpenBao's KV, `platform/access-headscale` (`api-key`) and `platform/access-device-token`
(`token`, an IAM service token with `admin`, for the device service's desired state); External Secrets puts them
with the internal CA in the Secret `access-stations`:

```sh
kubectl -n kaldera-remote-access exec deploy/headscale -- headscale apikeys create --expiration 90d
```

Store the printed key in OpenBao at once and nowhere else; make a new one before it expires
(`headscale apikeys expire` the old one). The access service reaches Headscale's API in the cluster
(`https://headscale.kaldera-remote-access.svc`, a name on Headscale's certificate) and gives stations
`ACCESS_HEADSCALE_LOGIN_SERVER` (`server_url`) to join at; set it and `ACCESS_HEADSCALE_BASE_DOMAIN`
(`dns.base_domain`) in the access workload for the site. Run `ssh-setup.sh` again for the `station-admin` role.

The keys it mints are single-use, for an ephemeral node tagged `tag:station`, and expire at the session's end; they
belong to no user. When a session ends (End now, revoking its grant, or its end time) the service clears the
station's desired state, deletes the station's node from Headscale and, when ended early, revokes the certificate.
A sweep every 10 seconds catches sessions that ran out and retries cleanups that failed.

**Each station:** run `deploy/station/prepare-station.sh` with the client CA, then turn remote access on in the
agent's settings (see the station guide, Remote access). The station's sshd needs no host certificate: the agent
reports its host key, and engineers get it as their `known_hosts` line.

**Break-glass.** If Headscale, OpenBao or the access service is down, log in on the server's local or out-of-band
console with the installation's local administrator account (its password is kept offline, not in OpenBao);
sshd's settings do not apply there, and `AllowUsers` keeps that account off SSH. If only the
access service is down, an OpenBao admin can sign a certificate directly:
`bao write -field=signed_key ssh-client-signer/sign/platform-admin public_key=@id_ed25519.pub key_id="<email> break-glass <reason>"`.
