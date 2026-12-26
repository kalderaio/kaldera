# Secrets, keys and authorization in the cluster

No secret value is in Git. The only credentials in the repository are the development ones in
`deploy/local/config`, and production refuses them (below). Secrets live in OpenBao and reach pods as Kubernetes
Secrets through External Secrets.

## OpenBao and External Secrets

OpenBao runs in namespace `openbao` with 3 replicas and Raft storage (`deploy/gitops/apps/openbao.yaml`). Secrets
are in a KV v2 engine mounted at `kaldera/`. External Secrets reads them through the `openbao` ClusterSecretStore
(`deploy/secrets/stores.yaml`), which logs in with Kubernetes auth as role `external-secrets`.

`deploy/secrets/external-secrets.yaml` declares every ExternalSecret. Most refresh hourly; the IAM public keys
refresh every 5 minutes. Two more stores read in-cluster Secrets: `rook-ceph-users` copies the object store users'
keys from Rook, and `strimzi` copies the Kafka users' certificates from Strimzi. The OpenStack profile
(`deploy/openstack/secrets`) drops the Rook store and reads object store keys from OpenBao at
`objectstore/<consumer>` instead, plus the cloud credentials at `openstack/cloud`.

The main KV paths:

| Path | Holds | Used by |
|---|---|---|
| `postgres/<service>` | the service's database password | CloudNativePG (managed roles) and the service |
| `platform/<service>-token`, `platform/<service>-service-token` | the service's IAM service token | services that call other services |
| `iam/signing-private-key`, `iam/signing-public-keys` | the token signing key and its JWKS | IAM alone; every service |
| `iam/mfa-key` | 32 random bytes (hex) sealing TOTP secrets, keying recovery-code hashes and sealing the audit trail | IAM alone |
| `clickhouse/*` | ClickHouse users and the cold-tier bucket | ClickHouse and its clients (projector, wavearchive, fdsnws, dataapi, qc, health) |
| `openfga/preshared-key` | OpenFGA's client key | every service that checks permissions |
| `pki/region-ca` | the region's internal CA | services that verify internal TLS, such as the object store's |
| `platform/assistant-service-token`, `platform/assistant-provider` | the assistant's IAM service token (used only to ask IAM for delegated tokens), and its model provider's key: the Claude API key or the on-site model server's token, only on sites that turn a provider on | the assistant ([AI assistant](../analysis/assistant.md)) |
| `platform/*` (other keys) | encryption keys and provider credentials: live video, broadcast, alert routing, fleet release keys, remote access | the owning service |
| `federation/<region>` | MirrorMaker 2 certificates | the national region |

## Development credentials are refused in production

With `KALDERA_ENV=production`, a service refuses to start when a database URL, ClickHouse password, bootstrap
password, device or federation token looks like a committed development credential (it contains `dev-`, `-dev`,
`kaldera-dev` or `iam-dev`). Ingest and dataapi also refuse to start in production without the registry's stream
inventory.

Static tokens (`TOKENS_FILE`, the development `tokens.json`) are for development only. With `KALDERA_ENV=production`
a service reads none and refuses to start when `TOKENS_FILE` is set, or when it has no IAM public keys
(`SIGNING_PUBLIC_KEYS_FILE` or `AUTH_KEYS_URL`). Every production principal, person, service or device, uses a
token issued by IAM.

## Service tokens

A service's token is issued by IAM, not written by hand. A platform owner issues it in the console's Identity & access
(Service tokens, kind service, subject such as `qc` or `stations-reader`), grants the subject what it needs, and
stores the token at the service's `platform/...` path in OpenBao. Tokens can be listed and revoked in the same page;
see [Authentication and authorization](../architecture/auth.md).

## OpenFGA in the cluster

OpenFGA (`deploy/k8s/base/openfga`, image `docker.io/openfga/openfga` as pinned in the mirror lock) decides every
permission. It runs two stateless replicas in `kaldera-platform` and keeps the model and relationships in the
`openfga` database of the CloudNativePG cluster (role `openfga`, password at `postgres/openfga` in OpenBao).
Clients present a pre-shared key, at `openfga/preshared-key` (property `key`), mounted from `openfga-preshared-key`.
Within the platform application:

1. `openfga-migrate` (PreSync) migrates OpenFGA's schema;
2. the Deployment and Service come up in sync wave -2;
3. `openfga-bootstrap` (a Sync hook in wave -1, running `iam authz bootstrap`) creates the store `kaldera` and
   writes the model of this release if the store does not have it;
4. the services roll out. Each finds the model whose content matches its own, so replicas of the previous release
   keep evaluating theirs until they are replaced.

Every platform pod may reach OpenFGA on port 8080 (`egress-openfga`, `ingress-openfga-from-platform`). A service
configured with `AUTHZ_URL=http://openfga:8080` and `AUTHZ_TOKEN_FILE` reports OpenFGA in its readiness, and
denies every check while it cannot reach it. The first administrator's grant is written by IAM with the bootstrap
account; everything else is granted through IAM's bindings.

### Token signing keys

IAM signs every token with an Ed25519 private key that only IAM mounts (`iam-signing-private-key`,
`IAM_SIGNING_PRIVATE_KEY_FILE`). Every service, and IAM, mounts the public keys (`iam-signing-public-keys`, a JWKS
file, `SIGNING_PUBLIC_KEYS_FILE`) and verifies tokens offline. A service can verify a token but cannot mint one.
IAM also serves the public keys at `GET /v1/keys`. Services read the mounted file again every minute, so a key added
to OpenBao reaches them without a restart, after External Secrets' refresh (5 minutes) and the kubelet's sync.
`AUTH_KEYS_URL` makes a service also poll IAM's endpoint; it must be https, or http on a loopback address, because
a key fetched from it can sign tokens. The cluster does not set it.

A token (format v1) is `base64url(claims).v1.kid.base64url(signature)`, signed over everything before the last
dot; the key id names the public key that verifies it. A token signed with any key not in the public keys is
refused.

**Rotation**:

1. Publish: save the current keys (`curl https://<iam>/v1/keys > public-keys.json`, or the OpenBao value), then
   `iam keys generate next.pem public-keys.json` adds the new public key beside them. Store the file at
   `iam/signing-public-keys` and wait until every service has it (10 minutes; `kubectl annotate externalsecret
   iam-signing-public-keys force-sync=$(date +%s) --overwrite` skips External Secrets' wait).
2. Sign: store `next.pem` at `iam/signing-private-key` and restart IAM (`kubectl rollout restart deployment/iam`)
   once the secret has synced. Delete the local `next.pem`.
3. Retire: once every token signed with the old key has expired or been reissued (8 hours for sign-ins; service and
   device tokens issued before step 2, including station tokens that never expire, must be reissued first), remove the old key from `public-keys.json` and store
   it again. A key that may have leaked is retired at once, accepting that its tokens stop working.

### Second factors and break-glass accounts

IAM's MFA key (`iam/mfa-key`, property `key`, mounted from `iam-mfa-key` as `IAM_MFA_KEY_FILE`) is created once with
`openssl rand -hex 32`; IAM refuses to start without it. It cannot be rotated in place: losing or replacing it makes
every authenticator app and recovery code useless (passkeys keep working), and every person with only those must be
reset. The audit trail's older entries then no longer match their [seals](../architecture/auth.md#seals); accept them
with `iam audit accept`. Back it up with OpenBao. Passkeys need `IAM_WEBAUTHN_RP_ID` and `IAM_WEBAUTHN_ORIGINS`, the console's host
and its https origin, in the site's overlay; renaming the console's host invalidates every passkey.

**Lost factors.** The person uses a recovery code, then sets up a new factor and replaces the codes in their
profile. Without one, an administrator confirms who they are out of band (in person or by a call back to a known
number), then resets their second factors on their page in Identity & access. The reset is audited as `mfa.reset`;
review those entries weekly.

**Lost password.** In the same way, an administrator confirms who the person is, then resets the password on their page and
gives them the temporary one in person or by phone, not by email. When an account may be in someone else's hands, disable
it first, revoke the person's SSH certificates under Remote access, and enable it again after the reset. Review
`password.reset` entries weekly too.

**Break-glass.** Each installation keeps two administrator accounts that are not anyone's daily account, for when
every administrator has lost their factors or IAM's policy locks people out during a crisis:

1. Create `breakglass-1@<site>` and `breakglass-2@<site>` and bind them `owner` on the
   platform. Sign in to each with its temporary password within 72 hours and set a long random one.
2. Enrol two hardware keys (FIDO2, such as YubiKeys) on each as passkeys, and no authenticator app; print the
   recovery codes.
3. Seal each account's password, one key and its recovery codes in an envelope; keep the envelopes in two separate
   safes (the observatory and the regional office), the second keys with the head of the observatory.
4. Use: two people open an envelope, sign in, do the minimum (reset an administrator's factors, relax the policy),
   and record why in the log book. Afterwards change the password in the account's profile, review the audit trail (`actor` the break-glass
   account) and reseal.
5. Test both accounts every quarter, and when the console's host changes, which invalidates the passkeys.

External apps registered in IAM are learnt by every service that checks app tokens, with one IAM service token for
`service:apps-reader` (it needs no grants). After IAM is up, issue it once from the console's Identity & access (Service
tokens, kind service, subject `apps-reader`) and store it at `platform/iam-apps-reader-token` (property `token`);
External Secrets mounts it from `iam-apps-reader-token`. Until it is there, tokens of external apps are refused;
first-party apps are not affected.

Every service adds its changes to the audit trail with one IAM service token for `service:audit-writer` (it needs no
grants). Issue it the same way (subject `audit-writer`) and store it at `platform/iam-audit-writer-token` (property
`token`); External Secrets mounts it from `iam-audit-writer-token`. Until it is there, and when it expires, services
keep their entries in memory and warn in their logs. Replace the token before it expires; services read the file again
for every batch, so none needs a restart. Anyone holding the token can add entries under any service's name, but can
read, change or delete none.
