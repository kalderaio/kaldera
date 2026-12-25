# Broadcast

Broadcast keeps the contacts the platform warns and informs (agencies, villages, schools, newsrooms and the people in
them), reviewed message templates, the channels messages leave by (WhatsApp, email, SMS, Telegram), and broadcasts:
who gets them, their approval, sending, delivery, replies and acknowledgements. The console app is
`console/apps/broadcast`. The service is `platform/cmd/broadcast` with its code in `platform/internal/broadcast`, and
its contract is `contracts/openapi/broadcast.yaml`.

## What it holds

| Thing | What it is |
|---|---|
| Contact | A person with phone numbers, email addresses, WhatsApp and Telegram, an organisation, a region, a language, static groups and consent per channel (opted in or out, when and how). Its activity is every change, consent decision, message and reply. |
| Organisation | An agency, village office, school, newsroom… Deleting one keeps its contacts. |
| Group | A list filled by hand, or a segment whose members follow rules (regions, organisation types, organisations, languages, lists, having an address on a channel). |
| Suppression | An address that is never sent to on a channel (a hard bounce, a complaint, an invalid number). |
| Template | Reviewed wording per language and channel, with `{{variables}}`, versioned. Each language's WhatsApp text has its own WhatsApp approval. |
| Channel | Its settings, write-only secrets, daily quota, rate, cost and opt-in rule, and the provider that sends it. |
| Sending policy | Quiet hours, which priorities need approval, the time zone, retention, stop and acknowledgement keywords. |
| Broadcast | A message to an audience on some channels, with a priority, CAP details for warnings and emergencies, a schedule, an SMS fallback and an acknowledgement request. Once sent: its recipients, who was left out and why, and their delivery history. |
| Reply | A message back from a contact: an acknowledgement, a question, STOP or other. |

Contacts are deduplicated on request (shared email or phone, or nearly the same name in the same organisation) and
merged: the primary keeps every address, group and note of the others and their history, and on each channel the
most recent consent decision wins. A CSV import maps columns in the browser and sends rows; each row is checked like
a new contact, a duplicate (same phone or email) is skipped, updated or created again, and bad rows are reported.

## Rules

- **Who receives a broadcast.** Members of its groups and segments, people of its organisations and contacts named
  one by one, minus exclusions. On each channel a contact is left out when they have no valid address there, are on
  the suppression list, opted out, or the channel requires an opt-in (WhatsApp always does) that is not recorded.
  Opt-outs win for every priority, emergencies included.
- **Two-person rule.** A template's last editor cannot approve it; a broadcast's submitter cannot approve it (403).
  Priorities in the policy's `approval_priorities` (by default advisories, warnings and emergencies) must be approved
  before sending.
- **Send checks** (refused with 422 naming each): channels chosen and connected; a message in every language in use
  on every channel; WhatsApp only from the broadcast's template, approved by WhatsApp and unchanged; every variable
  filled; CAP event, area and a future expiry for warnings and emergencies; a schedule not in the past; at least one
  reachable recipient; when sent now, each channel's remaining daily quota covering its messages (SMS counts
  segments).
- **Quiet hours.** Routine messages and advisories due in the quiet hours wait until they end (`held_until`); messages
  still queued when they begin wait too. Warnings and emergencies go out at any hour.
- **STOP.** A reply that is a stop keyword opts the contact out of that channel at once (`keyword_stop`), and messages
  to them still queued on that channel are cancelled. START or MULAI opts them back in (`keyword_start`).
- **Acknowledgements.** With `request_ack`, a reply carrying an acknowledgement keyword marks the recipient
  acknowledged and arrives handled.
- **CAP and the report.** A warning's CAP 1.2 alert and a broadcast's per-recipient report (CSV) are built in the
  console from the broadcast and its recipients.

## Sending

`POST /v1/broadcasts/{id}/send` takes a snapshot: one recipient per contact and channel, the exclusions with their
reason, the contact values (name, organisation, role, region) and, with `fallback_sms`, where an SMS would go if a
WhatsApp or Telegram message fails. The recipients are the queue.

The dispatcher (in every replica, a pass every `BROADCAST_DISPATCH_EVERY`, and at once after a send or a retry):
1. claims the due messages in one transaction, under the service's PostgreSQL advisory lock, so two replicas never
   claim the same message. A message whose broadcast was cancelled, or whose contact has opted out since, ends
   cancelled. A message waits when the quiet hours hold it, the channel's daily quota is spent (until the next day in Asia/Jakarta) or the
   channel's pace is ahead (each message moves the pace on by 60 s ÷ `rate_per_minute`);
2. sends them outside the transaction, a few at a time;
3. records each result: sent (with the provider's message id) or failed with a reason, temporary (retryable) or
   permanent. A WhatsApp or Telegram failure queues the SMS fallback.

A claim lapses after two minutes: if a replica dies mid-send, another sends what it claimed. A message may then go
twice; none is lost. Receipts (delivered, read, failed) and replies arrive later from the provider. A provider
without receipts (an SMTP relay, Telegram) counts an accepted message as delivered; a sent message with no receipt
for a day counts as settled. A broadcast is `sending` until every recipient settles, then `sent`, `failed` (every
message failed) or `cancelled`. Retrying sends the temporary failures again, as a new attempt.

## Providers

`BROADCAST_PROVIDERS` names the provider of each channel; a channel not named is **simulated**. The channel's
`provider` field shows which, and the console marks simulated channels.

| Channel | Provider | Status | What it needs |
|---|---|---|---|
| any | `simulated` | Default, the demo's | Nothing. No message leaves. Delivery, failures with real reasons, reads, acknowledgements, questions and the odd STOP are played from each message's key, so a reload shows the same story. WhatsApp template reviews take twenty seconds; promotional words are refused. |
| email | `smtp` | Real | Channel config `smtp_host`, `smtp_port`, `smtp_username`, `from_address` (and `from_name`, `reply_to`), secret `smtp_password`. STARTTLS on any port but 465 (implicit TLS); a relay without TLS only with `BROADCAST_SMTP_PLAIN=true`, refused in production. Accepted by the relay counts as delivered; bounces come back to the from address. |
| whatsapp | `whatsapp_cloud` | Real | A WhatsApp Business account on the Cloud API: config `phone_number_id`, `business_account_id`, secret `access_token` (a system-user token with `whatsapp_business_messaging` and `whatsapp_business_management`). Messages are sent as the approved template `kal_<template id>_<language>` with named parameters; **Submit to WhatsApp** creates that template, and the service asks for the decision every few seconds. `BROADCAST_WHATSAPP_API` overrides the Graph API version. |
| sms | `sms_http` | Real | A Twilio-style gateway: `BROADCAST_SMS_URL` (its message endpoint, such as `https://api.twilio.com/2010-04-01/Accounts/<sid>/Messages.json`), `BROADCAST_SMS_ACCOUNT` (the basic-auth user; without it the key is a bearer token), config `sender_id`, secret `api_key`. With `BROADCAST_PUBLIC_URL` each message asks for status callbacks. |
| telegram | `telegram_bot` | Real | A bot from @BotFather: config `bot_username`, secret `bot_token`. A bot can write to a person only after they started it, by their numeric chat id (an @username reaches public channels and groups). Accepted counts as delivered; Telegram reports no reads. |

For example `BROADCAST_PROVIDERS=email=smtp,whatsapp=whatsapp_cloud,sms=sms_http,telegram=telegram_bot`. Turn a
channel on in this order: put its credentials in the secret store, name its provider, set its config and secret
references in **Channels**, send a test message, and (for receipts and replies) register the callback.

## Credentials

A channel secret is never returned, logged or stored in the clear. Written in the console it is sealed with
AES-256-GCM under the key in `BROADCAST_SECRETS_KEY_FILE` (32 bytes, hex or base64), bound to its channel and name.
Instead of a value, a secret may be a reference to where the secret store keeps it:
- `ref:file:NAME`: a file in `BROADCAST_SECRETS_DIR` (default `/var/run/secrets/broadcast`), as the external secret
  `broadcast-providers` mounts every property of `platform/broadcast-providers` in OpenBao
  (`whatsapp-access-token`, `email-smtp-password`, `sms-api-key`, `telegram-bot-token`, …);
- `ref:env:BROADCAST_NAME`: an environment variable whose name starts with `BROADCAST_` (the demo's seed uses these).

References are read at send time, so rotating a credential in OpenBao needs no change here. Without a key, only
references are accepted. Rotating the sealing key makes sealed secrets unreadable (the channel's messages fail
`provider_auth`): write them again, or use references.

## Callbacks

Providers report receipts and replies to `/v1/webhooks/{provider}` through the console's proxy
(`https://<console>/api/broadcast/v1/webhooks/…`; set `BROADCAST_PUBLIC_URL` to `https://<console>/api/broadcast`).
They carry no token; each is verified by the provider's own signature or secret, and is off until that is set:

| Endpoint | Verified by | Set up |
|---|---|---|
| `POST /v1/webhooks/simulated` | `X-Signature-256: sha256=<hex HMAC-SHA256 of the body>` with `BROADCAST_WEBHOOK_SECRET_FILE` | Tests and demos: a reply (`{"type":"reply","channel","from","text"}`) or a status (`{"type":"status","ref","status","reason"}`). |
| `GET`, `POST /v1/webhooks/whatsapp` | The subscription handshake with `BROADCAST_WHATSAPP_VERIFY_TOKEN_FILE`; `X-Hub-Signature-256` with the Meta app secret in `BROADCAST_WHATSAPP_APP_SECRET_FILE` | In the Meta app: Webhooks, the callback URL and verify token, subscribe the WhatsApp account to `messages`. |
| `POST /v1/webhooks/sms` | `X-Twilio-Signature` (HMAC-SHA1 of `BROADCAST_PUBLIC_URL` + path and the sorted form) with the SMS channel's `api_key` | Status callbacks are asked per message; set the number's incoming-message URL to the same endpoint. |
| `POST /v1/webhooks/telegram` | `X-Telegram-Bot-Api-Secret-Token` equal to `BROADCAST_TELEGRAM_WEBHOOK_SECRET_FILE` | `https://api.telegram.org/bot<token>/setWebhook?url=<endpoint>&secret_token=<secret>` |

Email has no callback: bounces arrive at the from address; add hard bounces to the suppression list.

## Who may do what

Permissions are on the platform (the `broadcast.*` section of `contracts/authz/permissions.yaml`): contacts, broadcasts,
replies and channels are for operators (contacts are personal data); analysts and operators read templates;
operators write templates and broadcasts and send them; reviewers approve; only owners configure channels and the
sending policy. Approving, sending and configuring are not delegable to external apps. The caller is always the
person the token names.

## Running it

| Setting | Meaning |
|---|---|
| `BROADCAST_ADDR` | Listen address, default `:8114`. |
| `BROADCAST_DATABASE_URL` | PostgreSQL; required in production (without it, everything is in memory). |
| `BROADCAST_MIGRATE` | `auto` applies migrations at start; `check` (production) refuses to start until the `broadcast-migrate` Job applied them. |
| `BROADCAST_PROVIDERS`, `BROADCAST_SMTP_PLAIN`, `BROADCAST_WHATSAPP_API`, `BROADCAST_SMS_URL`, `BROADCAST_SMS_ACCOUNT`, `BROADCAST_TELEGRAM_API` | Providers, above. `BROADCAST_TELEGRAM_API` replaces Telegram's API address, for tests. |
| `BROADCAST_SECRETS_KEY_FILE`, `BROADCAST_SECRETS_DIR` | Credentials, above. |
| `BROADCAST_PUBLIC_URL`, `BROADCAST_WEBHOOK_SECRET_FILE`, `BROADCAST_WHATSAPP_APP_SECRET_FILE`, `BROADCAST_WHATSAPP_VERIFY_TOKEN_FILE`, `BROADCAST_TELEGRAM_WEBHOOK_SECRET_FILE` | Callbacks, above. A file the secret store did not mount leaves its endpoint off. |
| `BROADCAST_DISPATCH_EVERY` | How often the dispatcher looks for due messages, default `500ms`. |

`broadcast migrate up|status|check` runs the migrations; `broadcast seed` writes the demo's fictional contacts
(example.org addresses, +62 812-0000-xxxx numbers), groups, templates, channels on the simulated provider and a
broadcast in each state, keeping what exists. `/readyz` reports PostgreSQL and OpenFGA. Changes are audit-logged with
the person and the resource name; secret values never are. Delivery records and replies older than the policy's
`retention_days` are deleted hourly; broadcasts keep their counts.

In Kubernetes (`deploy/k8s/base/broadcast`): two replicas, the migrate Job, network policies that let it reach only
PostgreSQL, IAM and OpenFGA, and SMTP/HTTPS outside the cluster for the providers (a NetworkPolicy cannot name
hosts: narrow it with the CNI or an egress proxy), and the external secrets `broadcast-database`,
`broadcast-secrets-key` and `broadcast-providers`.

Locally, `scripts/local/demo.sh` creates the key and the simulated-callback secret in `.state/demo`, seeds and starts the
service with every channel simulated. `make e2e-broadcast` runs `scripts/e2e/broadcast.sh` against it: sign-ins,
permissions, contacts, import, the two-person rule, sending and settling, a STOP callback, quiet hours and write-only
secrets. The Go tests (`go test ./internal/broadcast/`, with `TEST_POSTGRES_URL` for PostgreSQL) cover every endpoint
and rule, the dispatcher, the providers against fake servers and the callbacks' signatures.
