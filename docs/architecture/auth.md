# Identity and authorization

Who a request comes from, and how the platform decides what it may do.

## Principals

Every request carries one principal, and every audit record names it:

- `user:<email>`: a person signed in to IAM (and the console apps that act for them through token exchange, and the
  services that act for them with delegated tokens);
- `group:<id>`: its members, with an optional end to each membership;
- `service:<name>`: an application or platform service acting on its own;
- `device:<id>`: a station's agent or a gateway, by bearer token or by its X.509 device certificate.

Tokens name the principal (`sub`, `kind`), their expiry and an id for revocation, and nothing about permissions.
IAM (`platform/cmd/iam`, PostgreSQL) signs them with Ed25519, and services verify them locally with IAM's public
keys, so a request never calls IAM. User tokens last 8 hours. Service tokens last a year unless asked otherwise; IAM
records each one it issues but never stores the token itself. Passwords are bcrypt hashes, and login answers a wrong
password, an unknown user and a malformed address the same way, in the same time. After 10 failed sign-ins for one
address, or 100 from one client address, in 15 minutes, login answers 429 with `Retry-After` before checking any
password (counters are per replica). Every change to users, grants and
tokens goes to IAM's audit trail with its actor. When no users exist, the first administrator is created from
`IAM_BOOTSTRAP_EMAIL` and `IAM_BOOTSTRAP_PASSWORD`.

**Service tokens can be revoked.** An admin lists issued service tokens with IAM's `GET /v1/service-tokens` (never
the token itself) and revokes one with `DELETE /v1/service-tokens/{id}` (idempotent, audited as `token.revoke`).
`GET /v1/revocations` lists the ids of revoked tokens not yet expired; it needs no credential, since an id is useless
without its token. Every service with `AUTH_REVOCATIONS_URL` polls it every 30 s and refuses those tokens; when IAM
cannot be reached the last list stays in force. A leaked service token is therefore cut off within 30 s without
rotating the signing key.

**A person's session can be ended.** IAM records every sign-in with its time, method, client address and browser, and
puts its id (`sid`) in the token. A refreshed token, one exchanged for an app and one delegated to a service carry the
same id. An administrator sees where a person is signed in on their page in Identity & access, and ends one session or
all of them (`GET` and `DELETE /v1/users/{email}/sessions`, audited as `session.revoked`). Signing out ends the session
too. IAM refuses an ended session at once; other services do so within 30 s, through the same revocation list. The
sessions of a disabled or expired account are on that list without anyone ending them. Open event and waveform streams stop
as well. A camera picture that is already playing goes on until it is closed. Ending a session does not
change the password: the person can sign in again unless the account is disabled or the password reset. An expired session is deleted at the next sign-in of anyone.

After the upgrade that adds sessions, everyone has to sign in once more: IAM refuses a sign-in that has none.

**An account can be disabled.** An administrator does so on the person's page (`PUT /v1/users/{email}` with
`disabled: true`, audited as `user.disable`). It ends the person's sessions and refuses their sign-ins at once; roles,
groups, history and the duty rota stay as they are. Disabling never waits for a second factor, so a stolen account can be
stopped quickly; enabling does (`user.enable`), and it does not bring old sessions back. Nobody can disable their own account.
An SSH certificate already issued works until it expires or is revoked under Remote access.

**Passwords.** A person changes their own in their profile (`PUT /v1/me/password`), with the current one; their other
sessions end. An administrator never chooses a password for someone else: a new account (`POST /v1/users`) and a
reset (`POST /v1/users/{email}/password/reset`) return a random temporary one, shown once. A reset also ends the person's
sessions. The temporary password works for 72 hours and only opens the step where the person sets their own (`mfa: password` at sign-in, then
`POST /v1/auth/password`), after which the second factor is asked as usual. When it runs out unused, the
person needs a reset. Audited as `user.create`, `password.reset` and `password.change`, never with the password. The
bootstrap administrator's password is the one configured, not a temporary one.

**Station tokens may never expire.** A summit station may not be visited for years, so IAM can issue a device token
(`device:<station>`) without an expiry; other tokens last 1 day to 5 years. Every verifying service accepts a token
without an expiry only if it is a revocable device token for one station (`signedtoken.NeverExpires`). IAM records
its expiry as 9999-12-31, so a revoked one stays on the revocation list for good, and revoking is the only way to
withdraw it. Registering a station on the Stations app's agents page creates its place if needed, issues such a token
and shows it once with the agent's settings; the station joins the station list within 30 s.

**People.** A person sets their own display name (`PATCH /v1/me`) and picture (`PUT /v1/me/avatar`). IAM decodes the
picture (JPEG or PNG, at most 5 MB and 8000 pixels a side), crops it to its centre square, scales it to 256 pixels and
re-encodes it as JPEG, so no metadata survives. Pictures are served only to user sessions; an administrator can
remove one but not set one. An account can have an end (`expires_at`): after it the person cannot sign in and their
tokens are not renewed. IAM logs a warning for every account and group membership that ends within 7 days, and
`GET /v1/users?expiring_within=7d` lists the accounts.

**Device certificates.** A device's X.509 certificate carries the URI SAN `spiffe://kaldera/device/<id>` (the
Common Name is the fallback) and authenticates as exactly `device:<id>`: it may upload as that producer and report
its own heartbeat and status. cert-manager issues them from `kaldera-device-ca`, an intermediate under
`kaldera-internal-ca` that signs only device client certificates; they last 90 days and renew 30 days before
expiry. ingest and device trust only the device CA for client certificates, so a service certificate can never act
as a device. Both keep their plain listener for in-cluster callers and add a mutual-TLS listener
(`<SERVICE>_MTLS_ADDR`, port 8443) published to the office LAN for the gateway hosts only
([deployment.md](../operations/deployment.md)); a missing or foreign certificate is refused at the handshake, and
renewed server certificates load without a restart. `AUTH_CERT_ONLY_DEVICES` (patterns such as `gw-*`) strips the
`device:` scope from bearer tokens of matching devices, so a leaked gateway token cannot upload. Gateways read
`GATEWAY_TLS_CERT`, `GATEWAY_TLS_KEY` and `GATEWAY_TLS_CA` and reload the pair when the files change;
`scripts/pki/export-device-cert.sh` copies a renewed pair to the gateway host. The shared code is `shared/devicetls`.

## Second factors

**Methods.** People prove a second factor with a passkey (WebAuthn: a platform authenticator such as Touch ID or
Windows Hello, or a hardware key), the primary method, or with an authenticator app (TOTP, RFC 6238), the fallback.
Ten recovery codes are shown once when the first factor is set up and can be replaced from the profile. There is no
email or SMS code: both are phishable, and mail or the phone network may be down during an eruption. Passkeys need
no outside service, so they work air-gapped; their relying party is the console's host name (`IAM_WEBAUTHN_RP_ID`,
over HTTPS with the internal CA, set in the site's overlay), and a passkey made for another host is refused.
Without it only authenticator apps are offered.

**Storage.** A passkey row holds the public key, the signature counter and the backup flags, nothing secret; a
counter that goes backwards is refused as a possible clone. A TOTP secret is sealed with AES-256-GCM under a key
derived from IAM's MFA key (`IAM_MFA_KEY_FILE`, from OpenBao), bound to the person's row. Recovery codes are kept as
HMAC-SHA-256 hashes under another key derived from it, so a copy of the database alone yields neither. Codes, secrets
and sign-in tickets are never logged or written to the audit trail.

**Policy.** The platform settings' `security.mfa` is `optional` (the default) or `required` for everyone. Whatever
it says, a second factor is required of administrators and of holders of high-impact permissions: issuing VONAs
(`aviation.notices.send`), public warnings and pages (`broadcast.messages.send`, `broadcast.pages.send`),
publishing alert levels (`events.assessments.review` on the main catalogue), IAM and settings administration, and
remote access (`access.certificates.create` on any target). A person for whom it is required cannot remove their
last factor.

**Sign-in.** `POST /v1/auth/login` checks the password. Without a factor (and none required) it returns the token.
With one it returns a ticket (10 minutes, 5 attempts) and the methods; `POST /v1/auth/mfa/verify` with the ticket and
a passkey assertion, a TOTP code or a recovery code returns the token. A person who must have MFA and has none gets
an enrolment ticket instead and sets up a passkey or an authenticator app with it before any token is issued. A TOTP
code is accepted 30 seconds either side and each step once. Wrong second factors are counted per person: 10 in 15
minutes give 429.

**Tokens and step-up.** User tokens carry `amr` (RFC 8176: `pwd`, then `mfa` and `hwk`, `otp` or `rcv`) and
`auth_time`. Exchanged app tokens copy both from the sign-in they come from, and a refresh keeps them. Critical
actions need a second factor from the last 10 minutes, checked locally by the service from the token
(`auth.RequireRecentMFA`), without calling IAM:

| Service | Routes |
|---|---|
| aviation | `POST /v1/notices/{id}/send` |
| broadcast | `POST /v1/broadcasts/{id}/send`, `POST /v1/pages` |
| events | `POST /v1/assessments/{id}/publish`, `POST /v1/assessments/{id}/withdraw` |
| access | `POST /v1/access/ssh-certificates`, `POST /v1/access/station-sessions` |
| iam | `PUT`/`DELETE /v1/bindings`, `POST /v1/presets/{id}/apply`, `PUT /v1/groups/{id}/members`, `POST /v1/groups` and `PUT /v1/groups/{id}` with members, `POST /v1/users` with bindings, `PUT /v1/users/{email}` enabling an account, `POST /v1/users/{email}/password/reset`, `DELETE /v1/users/{email}/mfa`, `PUT /v1/me/password` once one has a factor, `PUT /v1/settings` changing `security`, and adding or removing one's own factors once one exists |

Each of these operations is marked `x-step-up: true` in its service's OpenAPI contract, also when it steps up only
for some requests. That is the list other tools read (contractgen checks that only operations that change something,
under a known permission, carry it), and every service's tests check that the routes its code steps up are exactly
the ones its contract marks.

Without a recent factor they answer 403 with `code: mfa_required` and `WWW-Authenticate: Bearer
error="insufficient_user_authentication", max_age=600` (RFC 9470), never 401, which would end the console session.
The console then asks for the passkey or a code (`POST /v1/auth/mfa/verify` with the user token: the same session
with a fresh `auth_time`), exchanges app tokens again and retries once. Service, device and static tokens are not
people and pass.

**Delegated tokens.** A service that acts for the person using its app, such as `service:assistant`, trades the
person's token exchanged for that app for a delegated one: `POST /v1/tokens:delegate` with its own service token
and `{subject_token, ttl_seconds}`. Only a service granted `delegator` on `app:<id>` may (permission
`iam.tokens.delegate`; an explicit grant, never implied by a role), and only while its service token is not revoked,
the app is enabled, and the person's account is active and may open the app. The token (`kind: delegated`) names
the person (`sub`, so the principal is `user:<email>`), the app (`aud`) and the service (`act`), lasts 5 minutes by
default and at most 15, never past the token it was traded for, and is audited as `token.delegate`. Every check made
with it is narrowed to what the app declared, as for exchanged tokens. It never carries `amr` or `auth_time`
(verifiers refuse one that does), so `RecentMFA` is always false for it: every step-up operation refuses it with
403, `mfa_required` or earlier where the operation takes only a person's own sign-in or never an app's token,
whatever second factor the person gave. It cannot be exchanged, delegated again, refreshed or used to manage IAM.
Exchanged tokens are unchanged and keep the sign-in's `amr` and `auth_time`.

**Audit `via`.** Audit records name the principal as `by`, and the acting service as `via` when a delegated token
was used, so a change through the assistant reads `by user:ana@… via service:assistant`. Services' audit log lines
take both from the token (`auth.Token.AuditWho`); IAM's audit trail has a `via` column, filterable with
`GET /v1/audit?via=` ([Audit trail](#audit-trail)).

**Recovery.** A person who lost every factor uses a recovery code. Failing that, an administrator resets their
second factors in Identity & access (`DELETE /v1/users/{email}/mfa`, needing the administrator's own recent factor,
audited as `mfa.reset`); they set one up again at their next sign-in. Every enrolment, removal, regeneration, use of
a recovery code and step-up is audited (`mfa.*`), and a sign-in as `session.created` with its method. Break-glass accounts are in
[secrets.md](../operations/secrets.md).

## Permissions and roles

**One model decides.** OpenFGA (Zanzibar-style, relationships in its own PostgreSQL database) evaluates
`contracts/authz/model.fga`; its tests are `contracts/authz/*.fga.yaml`. Containment carries grants down: the
platform contains volcanoes, catalogues, apps, access targets and fleet resources; a volcano its stations and sites;
a station its streams; a catalogue its events. Catalogues inherit only ownership, so reading and picking in one is
always granted on it.

| Role | Can |
|---|---|
| `viewer` | read metadata and data |
| `analyst` | `viewer`, plus pick in a catalogue (on the platform: create catalogues) |
| `reviewer` | `analyst`, plus review, finalise, reject and restore |
| `operator` | manage stations, sites, equipment, programs, rollouts and feeds |
| `owner` | everything on the resource, including granting roles on it |
| `admin` | on the platform only: owner of everything |

Narrow relations are granted on purpose and never implied by `viewer`: `precise_location_reader`, `device` (a
station's own agent), `writer` (appends to streams), `measurer`, `locator` and `classifier` (applications on a
catalogue, where its settings turn the task on), `signaller` (a service that raises and clears
its own alarms), `remote_access_requester`, `app_user`, `log_reader` and `downloader`
(releases). In a catalogue, a reviewer edits any event and an analyst their own, except where the catalogue shares
editing (the default one). Public reading is a grant to `user:*`. Any grant can end by itself (`valid_until`).

**Resources have full names**, `//<service>.openkaldera.org/<collection>/<id>…`, listed with their authorization type
in `contracts/resources.yaml`; Go (`contracts/go/resname`) and TypeScript helpers are generated from it. Existing ids
stay; the object in the model is `<type>:<the service's id>` (`station:ST01`, `catalogue:main`), so a grant survives
a change of the name's parent.

**Services check named permissions**, `<service>.<resource>.<verb>` (`events.events.update`,
`registry.sites.readPreciseLocation`), through `platform/internal/authz`. `contracts/authz/permissions.yaml` maps
each to a relation on the resource's type and lists the routes that need it. Answers are cached for 10 seconds;
when OpenFGA cannot be reached, checks are denied and readiness reports it.

**IAM manages grants as bindings**: a role on a resource for a principal, optionally until a time. Granting needs
`owner` on the resource. `GET /v1/bindings?resource=` says who has access and why (directly, through a group, or
inherited from a container), `GET /v1/check` answers "Can X do Y on Z?", and `GET /v1/me/permissions` tells the
console which actions to show. Group memberships and app access are relationships too; presets are sets of
bindings applied in one request. Services write the structural relationships of what they own (a station in its
volcano, an event in its catalogue and its author), and each rewrites them from its own data on start-up, so a
failed write heals. Long-lived connections (the events change stream) check access again every minute.

**Apps a person may open** are `app_user` grants on `app:<id>`, or on the platform for every app. `GET /v1/me`
returns the person's `groups` and `apps`; the console's Services menu shows only those apps, and opening another
app's address shows a no-access page. IAM's token exchange refuses an app to anyone without the grant. App access is
a convenience, never the only barrier: services check every request, so an app without the permissions for its data
shows nothing. The presets (`GET /v1/presets`, applied with `POST /v1/presets/{id}/apply`) cover the common cases:
administrator, operator, viewer, analyst, volcano analyst, seismologist, staff, and three narrower ones. Guest gets the
overview, cameras and help apps and listed stations; external researcher gets the picker, notebooks and help, listed
stations and the official catalogue; intern gets the picker, network and help and reads every station. An external
researcher or intern picks in a catalogue of their own ([seismic](../seismology/seismic.md)).

## Audit trail

IAM keeps one audit trail for the whole platform, shown in the console's Audit app (`iam.audit.read`). Its table takes
new rows only: the database refuses to change or delete one, and a change made around that shows
([Seals](#seals)). IAM writes its own changes in the transaction that makes
them; every other service hands its changes to `POST /v1/audit/entries` with the token of `service:audit-writer`, the
only principal that route takes.

- **What is recorded.** Every successful `POST`, `PUT`, `PATCH` and `DELETE` with a verified caller: when, the service,
  the person or service, `via`, the action, the target and, where the service describes it, details such as the
  version. The server code records it, so a new route is covered without more work.
- **Action names.** Every action is `resource.verb`, such as `catalogue.archive` or `alarm.acknowledge`; IAM refuses
  anything else, and notes about a change go in its details. The name comes from the operationId (`archiveCatalogue` is
  `catalogue.archive`), or from `x-audit-action` in the contract where that reads badly. The console shows each with its
  meaning, and filters by one action or a whole resource (`GET /v1/audit?action=session.*`). A new resource or verb
  needs its words in `console/packages/sdk/src/auditMessages.ts`; a test names the missing ones.
- **Sign-ins.** `session.created` gives the method and the client address, and how many attempts failed before it.
  `session.failed` has the actor `anonymous` and gives the reason: `password`, `second_factor`, `temporary_password`
  (one that ran out), `disabled` or `expired`.
  Within 15 minutes only the first failure for an account from each client address is recorded, then `session.blocked`
  when the account reaches the limit. An address without an account is recorded as `unknown account`, never as typed.
  `session.ended` is recorded when a person signs out, and `session.revoked` when an administrator ends their sessions;
  a session that runs out leaves no entry.
- **What is not.** Reads, refused requests other than sign-ins, dry runs, devices sending data, callbacks from message providers, and work
  a service does by itself, such as a scheduled job. In the contracts, `x-audit: none` marks calls that change nothing
  worth keeping (previews, read marks, assistant chat), and `x-audit: people` marks calls services make as routine
  (picks, readings, alarm signals): a person's call is recorded, a service's is not. An operation with `x-step-up` can
  never be marked `none`.
- **When IAM is away.** A service keeps up to 20,000 entries in memory and tries again until IAM takes them; each entry
  has an id, so none is kept twice. Entries still unsent when the service stops are written in full to its log, marked
  `audit=true`. A service that is killed loses its unsent entries, but the log line it wrote for each change remains.

### Seals

Someone who can administer the database can switch its protection off. So that this shows, IAM numbers the entries
without gaps and seals each one together with the seal before it (HMAC-SHA-256). The key is derived from IAM's MFA key,
which is not in the database, so nobody with only the database can seal a changed entry again.

IAM recomputes every seal when it starts and every hour, and looks at the newest entry every minute. The result is in
the Audit app, with **Check now**, and at `GET /v1/audit/integrity`. It finds an entry that was changed, entries
removed, rows IAM did not write, and newest entries that are gone. A finding is written to IAM's log as an error, and
the health service (`HEALTH_IAM_URL`) makes it an incident, so the alarms service notifies whoever is on duty for
platform health.

**When it finds something.** Find out who had access to the database, and compare the entries with a backup and with
the services' logs, which hold a line for every change. Then, on a host with IAM's settings, run
`iam audit accept "what happened"`. The findings stay in the trail; checks count them as accepted and report only what
is new. `iam audit check` checks from the command line and exits with 1 when something is wrong.

**After a restore.** A database restored from a backup ends earlier than IAM remembers. Restart IAM after the restore, so
that it starts from the restored trail. Each hourly check also writes a checkpoint to IAM's log, the newest entry's
number and seal. Compare an old checkpoint with that entry's `seq` and `seal` to show that the trail still holds what
it held then.

**What it does not show.** Someone who has both the database and IAM's MFA key can write a new, valid trail; only the
checkpoints in the log would differ. IAM remembers the newest entry in memory: entries removed within the minute before
they were first seen, or while IAM is stopped, show only against the checkpoints. A sealed entry proves what IAM was
told, not that it was true.

`AUDIT_URL` (IAM's address) and `AUDIT_TOKEN_FILE` turn this on. Without them changes are only logged, and a Go service
in production warns about it when it starts. Issuing the token is described in
[secrets.md](../operations/secrets.md).

## Classification and data policy

Two controls apply on top of roles:

- **Classification** on every resource (`public`, `internal`, `restricted`). Precise
  coordinates of field sites, room plans and staff locations are `restricted` and need
  `registry.sites.readPreciseLocation`. The API returns coarsened geometry (for example rounded to 1 km) to everyone else.
  The API enforces this, never the console.
- **DataPolicy** on networks, streams and datasets: licence (for example CC BY 4.0), embargo period, citation
  and DOI (FDSN assigns DOIs to networks), and external sharing (FDSNWS, EPOS, WOVOdat). Query and export
  services enforce it.
