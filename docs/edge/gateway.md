# Acquisition gateway

The gateway (`edge/cmd/gateway`) runs on a machine in an observatory office. It reads data servers on the office
network, which are its sources, and uploads their streams to ingest as miniSEED 3 records with FDSN source
identifiers. One gateway can read several sources, of any supported kind.

## Supported protocols

| Kind | Server | What arrives | How the gateway resumes |
|---|---|---|---|
| `scream` | Scream! (TCP 1567) | GCF blocks: data and status | It takes live blocks on one connection (`0xf9`) and fetches missing 16-bit sequence numbers on a second connection (`0xff`). |
| `seedlink` | SeedLink 3.1, multi-station mode (often TCP 18000) | 512-byte miniSEED 2.4 records: Steim-1, Steim-2, INT16, INT32 or text | One connection carries all the source's stations. Each station resumes after the last sequence number it stored (`DATA <next>`). |

SeedLink 4 is not supported yet. The client keeps the handshake separate from the rest of the protocol, so version 4
can be added as a second handshake and packet reader. Uni-station mode is not supported either: the gateway always
sends `STATION` commands.

For SeedLink, the gateway converts miniSEED 2.4 to miniSEED 3 (`shared/mseed3`, `DecodeV2`):

- it reads the fixed header, blockette 1000 (encoding, byte order, record length) and blockette 1001 (microseconds);
- the record's start is its BTIME, plus the time correction when the header has not already applied it, plus
  blockette 1001's microseconds;
- the SID is built from the SEED codes;
- samples are re-encoded as Steim-2, falling back to 32-bit integers.

Log records stay text records.

## Data path

Every kind follows the same path:

1. A block or record is decoded and looked up in its source's mapping.
2. A mapped record is fsynced to the waveform buffer.
3. Data from an unmapped stream is kept raw in the unmapped buffer, tagged with its source. The stream is listed in
   the status (`unmapped`) and at `GET /v1/discovery` as a mapping ready to fill in. When the registry maps the
   stream later, the kept data is delivered.
4. Only after that does the source advance its state (sequence numbers) in `state.json`.
5. The uplink advances its buffer cursor only after ingest answers 200.

After a crash, the gateway may ask for data it already holds. The archive removes the duplicates. The gateway never
skips data.

## Configuration

The gateway's file holds only what is local to it:

```json
{
  "gateway_id": "gw-office-1",
  "sources": [
    { "id": "scream", "kind": "scream", "addr": "10.0.0.5:1567" },
    { "id": "office-sl", "kind": "seedlink", "addr": "10.0.0.7:18000" }
  ],
  "data_dir": "/var/lib/kaldera-gateway",
  "ingest_url": "https://ingest.example:8443",
  "fleet_url": "https://device.example:8443",
  "status_addr": "127.0.0.1:8092"
}
```

Everything else is stored in the registry. Each item reaches the gateway through its desired state
(`GET /v1/gateways/{id}/desired-state` on the device service) and is applied without a restart:

- each source's stream mapping;
- the canary;
- the link probes;
- for a SeedLink source, its request.

The console's [First installation](../operations/deployment.md#first-installation) page adds the first gateway and
writes its file. Afterwards you edit the mapping on the Gateways page (Mapping tab) or with
`PUT /v1/gateways/{id}/sources/{source}`:

```json
{
  "kind": "seedlink",
  "seedlink": { "stations": ["XX_SL01", "XX_SL02"], "select": ["00HH?"], "begin": "2026-12-01T00:00:00Z" },
  "streams": [
    { "network": "XX", "station": "SL01", "location": "00", "channel": "HHZ", "sid": "FDSN:XX_SL01_00_H_H_Z" }
  ]
}
```

- `stations` lists `NET_STA` codes without wildcards. Each station keeps its own sequence number.
- `select` holds SeedLink selectors that apply to every station: `[LL]CCC[.T]`, where `?` is a wildcard and `!`
  excludes.
- `begin` is where a station starts the first time it is read. Leave it empty to take live data only. A station with
  a stored sequence number always resumes from that number.

A changed request makes the gateway reconnect with the new request.

A source that the registry names but the file lacks is reported in the `DesiredStateApplied` condition. A SeedLink
source with no stations in the registry waits, and reports `SeedLinkConnected=false` with the reason
`NotConfigured`.

## Gaps

The gateway counts every packet the server no longer holds as an unrecoverable gap. It never skips one silently.
Each case is counted in the source's `gaps` and `lost` and in the counters `gaps_detected` and `blocks_lost`.

- **Scream!** The gateway asks again for every missing sequence number, up to `max_backfill`. A block Scream! no
  longer has, or that does not arrive after `resend_attempts` tries, is lost.
- **SeedLink, no selectors.** A station's sequence numbers count all its packets, so a jump of *n* means *n − 1*
  packets the server no longer held. Typically the gateway was away longer than the server's ring lasts.
- **SeedLink, with selectors.** Packets that are not selected also leave jumps, so jumps are not counted. Instead,
  after a reconnect, a stream whose data does not continue in time is counted as one gap. The number of packets lost
  is unknown.

Sequence numbers wrap at 2^24 (SeedLink) or 2^16 (Scream!). A large step backwards means the server restarted and
began numbering again. It is counted in `sequence_resets`, and the new numbers are taken.

## Health

`GET /v1/status`, pushed every 10 s to the device service, reports these fields for each source:

- `connected` and `since`;
- `last_packet`;
- `lag_seconds`: how long after the end of its data the last packet arrived;
- `packets`, `gaps` and `lost`.

Each kind adds its own fields:

- Scream!: the server name, `last_seq` and `pending_recovery`;
- SeedLink: the server's greeting, and for each station its sequence number, last packet and whether the server
  refused it.

The conditions `ScreamConnected` and `SeedLinkConnected` summarise the sources of each kind. When one is false, it
names the first server that is down (`acquisitionServers/<addr>`). The health service makes that server the root
cause.

## Simulators

- `edge/cmd/screamsim` is a Scream! server.
- `edge/cmd/slsim` is a SeedLink 3.1 server that publishes a synthetic signal as Steim-2 records. Its flags are:
  - `-backlog`: data published before the first connection, for `begin` to reach back to;
  - `-start-seq`: makes the sequence numbers wrap early;
  - `-drop-every`: closes every connection at an interval;
  - `-skip-every` and `-skip`: spend sequence numbers without packets, which the gateway must count as lost.

`make e2e-edge-seedlink` runs a gateway, slsim and ingest together.
