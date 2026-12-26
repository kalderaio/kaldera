# The outside watchdog

Kaldera watches its stations, its services and itself, and pages the team on duty. When Kaldera as a whole stops, so do
the pages: a power cut in the server room looks the same as a quiet night. The watchdog is a small program on another
machine that checks from there whether Kaldera still works, and tells people directly when it does not. None of its
messages pass through Kaldera.

It does not replace the [health service](monitoring.md) or the [alarms](../duty/alarms.md), which know which station or
service is at fault. It covers the case where they have fallen silent themselves.

## What it notices

Every 30 seconds it asks Kaldera, through the console's address:

| Message | It means | Look first at |
|---|---|---|
| Kaldera cannot be reached | no answer from the console's address | power, network, the cluster, the certificate |
| Kaldera's health service does not answer properly, or stopped checking | the console is up, but nothing behind it is being judged | the `health` pods, the database |
| No new data from any station | the newest data of all stations together is older than 10 minutes | the gateways, their link, ingest |
| Kaldera stopped evaluating alarms | the alarm service has not read the platform's health for 5 minutes | the `alarms` pods |
| Kaldera could not tell anyone about an alarm | an alarm is open and every page for it failed, or nobody was on duty | the rota, contacts, Broadcast's channels |
| It refuses the watchdog's token | the token expired or was revoked, or lost its role | issue a new token |

A problem must last three rounds before it is told, so a short interruption or a restarting service sends nothing. While it
lasts the message comes again every hour, and once more when it is over.

One silent station sends nothing here: that is an alarm in Kaldera.

## Where to put it

On a machine that does not share what can fail together with Kaldera: not in the cluster, not on the same power
supply, and best with its own internet connection (a mobile modem will do). A small single-board computer is enough.

If the watchdog fails, or the whole site loses power, it cannot tell anyone either. Two things cover that:

- **A ping to the outside.** After each round the watchdog opens the address in `ping`. A service elsewhere that expects it
  raises the alarm when it stops. This can be a hosted "dead man's switch" service, or a second watchdog at another site
  ([below](#two-watchdogs)). The connection goes outwards, so no port has to be opened. The pings also stop while none
  of the watchdog's own messages are being accepted.
- **A message every day** at `daily_at`, saying that the watchdog is running. If it does not come, check the watchdog.

Use at least two ways to reach people. If one stops accepting messages, the other one says so.

## Installing it

1. Issue a service token in the console's Identity & access (Service tokens, kind service, subject `watchdog`), and give
   `service:watchdog` the viewer role on the platform. It needs nothing more; it only reads.
2. Build the program and copy it to the machine. It is one file and needs nothing else:

   ```sh
   cd platform
   CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -o kaldera-watchdog ./cmd/watchdog
   ```

   Use `GOARCH=amd64` for an ordinary PC. It goes to `/usr/local/bin/kaldera-watchdog`.
3. Copy `deploy/systemd/watchdog.example.json` to `/etc/kaldera/watchdog.json`, `watchdog.env.example` to
   `/etc/kaldera/watchdog.env` (owner root, mode 0600) and `kaldera-watchdog.service` to `/etc/systemd/system/`. Fill in
   the first two.
4. Try it before it runs for good:

   ```sh
   set -a; . /etc/kaldera/watchdog.env; set +a
   kaldera-watchdog check   # looks once and prints what it finds; sends nothing
   kaldera-watchdog test    # sends a test message to everyone
   ```

5. `systemctl enable --now kaldera-watchdog`. A message says that it has started.
6. Prove it: cut the watchdog off from Kaldera for two minutes, for example by unplugging the office network while its own
   internet connection stays up, and wait for the message. Repeat this whenever you practise an alarm.

## Configuration

`${NAME}` in a URL, token or password is replaced by the environment variable of that name, so the JSON file holds no
secret.

| Key | Default | Meaning |
|---|---|---|
| `name` | required | what is watched; every message starts with it |
| `every` | `30s` | time between rounds |
| `fail_after` | `3` | rounds in a row before a problem is told |
| `repeat_every` | `1h` | how often a lasting problem is told again |
| `daily_at`, `timezone` | `08:00`, `UTC` | the daily message, or `off`; times in messages use the time zone, such as `Asia/Tokyo` |
| `ca_file` | | certificates to trust as well, for a site with its own certificate authority |
| `listen` | | address to receive beats on, such as `:8097` |

`checks`, each with an `id` and a `kind`:

| Kind | Settings |
|---|---|
| `kaldera` | `url` (the console's address), `token`, and how old things may be: `data_within` (`10m`), `health_within` (`2m`), `alarms_within` (`5m`). `0s` turns one off |
| `http` | `url` must answer without an error; with `contains`, the answer must hold that text |
| `beat` | something else must report in: `token`, `within` (`5m`) |

`notify`, each with an `id` and a `kind`:

| Kind | Settings |
|---|---|
| `telegram` | `token` (the bot's), `chat_id` |
| `email` | `host`, `port` (`587` with STARTTLS, or `465`), `username`, `password`, `from`, `to`. `plain: true` allows a relay without TLS, and then without a password |
| `webhook` | `url`, `token` (optional, sent as a bearer token). It receives JSON with `kind`, `site`, `title`, `text` and `at`, for an SMS gateway or a team chat that reads `text` |

Do not send email through a mail server that runs on the same machines or power as Kaldera.

## Two watchdogs

A second watchdog at another site can listen for the first one. On the second, set `listen` and add a check:

```json
{ "id": "office-watchdog", "kind": "beat", "within": "5m", "token": "${OFFICE_BEAT_TOKEN}" }
```

On the first, point `ping` at it:

```json
"ping": { "url": "https://watchdog.other-site.example.org/beat/office-watchdog", "token": "${OFFICE_BEAT_TOKEN}" }
```

The listener speaks plain HTTP, so put an HTTPS proxy in front of it. It also answers `/healthz` while it is finishing its
rounds.

## What it cannot see

- A message that was accepted but never read. Kaldera's page counts as sent once the channel took it.
- Whether the data is right. It only sees that some data arrives.
- Planned work. During an upgrade that takes Kaldera down, it sends its messages as usual.
