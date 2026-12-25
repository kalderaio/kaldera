# Remote access to stations

An administrator can ask, from the station's page in the console, for a shell on the station for 5 minutes to
2 hours. The access service signs a short-lived SSH certificate for the engineer and puts the session (its ID and end
time, no secret) in the station's desired state. Within one heartbeat the agent:
1. fetches a one-time join key for that session from the access service, with its own device token;
2. joins the private network as an ephemeral node (`station-<id>`), with the Tailscale library built into the agent:
   no separate client, no root, no open port on the station;
3. forwards TCP port 22 on its private address to the station's own sshd (`AGENT_REMOTE_SSH_ADDR`). Nothing else on
   the station is reachable through it.

The session ends at its end time by the station's own clock, even if the platform is unreachable then; also when
the desired state drops it ("End now") or the agent stops. The agent then leaves the network and removes its state
(`<DATA_DIR>/remote-access`). There is at most one session at a time. A failed join is retried with backoff until
the end time.

Heartbeats report it (`remote_access`: off, joining, connected until a time, failed with the reason, or refused),
and so does the health component `remote-access`, which is failing only while joining fails. While remote access is
on, heartbeats also carry the station's SSH host public key (`AGENT_REMOTE_HOST_KEY`). It travels with the station's
own device credentials, and the access service gives it to the engineer as the `known_hosts` line, so ssh checks the
station's identity without a host CA on the station.

**In the console.** On the station's page, the Remote access tab (administrators) asks for a reason, a duration and
the engineer's public key, and shows the certificate (copy or download), the `known_hosts` line and the `ssh`
command. Then it follows the station: waiting for its heartbeat, joining, connected until a time, failed, or refused
(remote access is off on the station), with a countdown and "End now". The engineer joins the private network first
(the Tailscale client, as for the servers) and connects with `ssh kalstation@station-<id>`. Sessions are also on
the Remote access page of Identity & access, as grants for `station:<id>`; revoking one there ends the session.

**Preparing the station.** Run `deploy/station/prepare-station.sh` as root, with `SSH_USER_CA_FILE` set to the client
CA public key. It is safe to run again. It creates the account `kalstation` (no password; passwordless sudo only
with `STATION_SUDO=1`) and sets sshd up like the platform servers:
- certificates signed by the client CA only, for the principal `kalstation`;
- no passwords, no keyboard-interactive login, no root login, no authorized keys files;
- the revocation list `/etc/ssh/revoked_keys` (kept current with `ACCESS_URL`, as on the servers);
- `LogLevel VERBOSE`, so the station's own log has each certificate's key ID (the engineer and the grant);
- listening on `127.0.0.1` only: sshd is then reachable through the agent during a session, or from the local
  console, and no longer from the station's network. Use the local console for break-glass.

Without a CA file the script leaves sshd's settings alone, so the station cannot be locked out.

**Logs.** The agent logs at warn, so these lines are always among the station's logs when `AGENT_LOGS_URL` is set:
joining and leaving (session, hostname, end time, why it ended), each forwarded connection when it opens and when it
closes (the engineer's private-network address, bytes each way, duration) and failed joins. The library's own
messages are logged at debug and are never sent to Tailscale. sshd sees every session as coming from 127.0.0.1; the
agent's lines give the real source.

| Variable | Default | |
| --- | --- | --- |
| `AGENT_REMOTE_ACCESS` | off | `on` lets the desired state open sessions. While off, the agent ignores requests and reports `refused`. |
| `AGENT_ACCESS_URL` | empty | The access service the agent fetches join keys from. Without it remote access stays off. |
| `AGENT_REMOTE_SSH_ADDR` | 127.0.0.1:22 | The station's sshd. |
| `AGENT_REMOTE_HOST_KEY` | /etc/ssh/ssh_host_ed25519_key.pub | Its host public key, reported so engineers can pin it. Unreadable: not reported, and the engineer checks the fingerprint by hand. |

To turn it on, after preparing the station: in `/etc/kaldera/agent.env` set `AGENT_REMOTE_ACCESS=on` and
`AGENT_ACCESS_URL` to the access service as the station reaches it (the console's host and `/api/access`, e.g.
`https://platform.example/api/access`), then restart the agent. The agent authenticates with its `DEVICE_TOKEN`; a
station that uses only a device certificate cannot join yet.

A forwarded connection with no traffic either way for 30 minutes is closed. Sessions over a radio link may be relayed
through the central office: fine for a shell, slow for copying large files.
