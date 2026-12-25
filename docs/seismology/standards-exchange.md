# Standards exchange: SeisComP, regional catalogues and ObsPy

Kaldera exchanges data with other systems through standard services only: SeedLink for realtime waveforms,
FDSN web services for waveforms, station metadata and events, StationXML for inventories and QuakeML 1.2 for
catalogues. A SeisComP system, a regional or national network, the ISC or EMSC catalogues, or an ObsPy
script can therefore stand on either side, and any piece can be replaced without a converter of our own.

Everything below needs a bearer token unless it says otherwise. An ObsPy client sends it with
`client.request_headers["Authorization"] = "Bearer <token>"`. A SeisComP module that cannot send headers needs a
proxy in front that adds the header for a service account with read-only roles.

## The services at a glance

| Direction | Standard | Where |
|---|---|---|
| Waveforms out, realtime | SeedLink 3 and 4 | `seedlink` on port 18000 (observatory LAN, no authentication) and 18500 (TLS, `AUTH JWT`) |
| Waveforms in, realtime | SeedLink 4 | `federate` pulls one SeedLink 4 server into ingest |
| Waveforms out, archive | fdsnws-dataselect 1 | `/fdsnws/dataselect/1/` on fdsnws |
| Stations out | fdsnws-station 1 (StationXML 1.2) | `/fdsnws/station/1/` on fdsnws |
| Stations in | StationXML 1.2, SeisComP inventory XML | `inventory import`, and Stations → Stream inventory → Import in the console |
| Events out | fdsnws-event 1.2 (QuakeML 1.2 BED, text) | `/fdsnws/event/1/` on fdsnws, served by events |
| Events out, files | QuakeML 1.2 BED | `GET /v1/events/quakeml`, `GET /v1/events/{id}/quakeml` on events |
| Events in | QuakeML 1.2 BED | `POST /v1/catalogues/{id}/import` on events, and Picker → Catalogues → Import |

Through the console's gateway the FDSN base URL is `https://<console>/api/fdsnws`, so ObsPy's
`Client("https://<console>/api/fdsnws")` finds `/fdsnws/event/1/query` and the others below it.

## SeedLink

**From kaldera to SeisComP.** SeisComP's `seedlink` plugin `chain_plugin` (or `slarchive`, `scart`, `slinktool`)
connects to port 18000 on the observatory network like any SeedLink 3 server. Configure a `chain` source in
SeisComP with `address = <host>:18000` and the streams to take. Port 18000 has no authentication, so it must stay on
the observatory LAN. A system in another region uses the TLS listener on 18500, which needs a SeedLink 4 client that
sends `AUTH JWT <token>` and shows only the streams that token may read.

**From SeisComP to kaldera.** `federate` pulls a SeedLink 4 server into ingest
(`FEDERATE_SOURCE=<host>:<port>`, `FEDERATE_STATIONS=XX_*`). A SeisComP system whose seedlink server speaks
SeedLink 4 can feed kaldera directly. For an older SeedLink 3 server, put a ringserver between the two: it
collects the SeedLink 3 stream and serves it as SeedLink 4. Streams must exist in the registry before their data is
accepted, so import the stations first (below).

## Station metadata

**Out.** `fdsnws-station` serves StationXML 1.2 at network, station, channel and response level. SeisComP converts
it with `fdsnxml2inv`:

```sh
curl -H "Authorization: Bearer $TOKEN" \
  "https://<console>/api/fdsnws/fdsnws/station/1/query?network=XX&level=response" -o xx.xml
fdsnxml2inv xx.xml > xx.scml
scinv merge xx.scml -o inventory.xml   # or: seiscomp update-config after copying into etc/inventory
```

**In.** `inventory import` and the console's Stations → Stream inventory → Import read StationXML 1.2 and SeisComP
inventory XML. Both show the change as a diff before it is saved. From SeisComP, export with
`scxmldump -fI -d <db> -o inv.scml` or convert with `inv2fdsnxml`.

Export, import and export again gives the same StationXML. This holds for pole-zero, FIR, coefficient
(including IIR) and polynomial stages, decimation, stage gains, sensitivity, comments, operators, site and
equipment. A golden test in fdsnws checks it. The response is also served as JSON at `GET /api/fdsnws/v1/response`.

## Events out: fdsnws-event

`/fdsnws/event/1/query` follows fdsnws-event 1.2. It supports:
- `starttime`/`endtime` (default: the last 30 days);
- a box, or `latitude`/`longitude` with `minradius`/`maxradius` in degrees;
- `mindepth`/`maxdepth` in km, `minmagnitude`/`maxmagnitude`, `magnitudetype`;
- `eventtype` as QuakeML types or local codes, with `*` and `?` wildcards;
- `includeallorigins`, `includeallmagnitudes`, `includearrivals`;
- `eventid`, `limit`/`offset`, `orderby` (time, time-asc, magnitude, magnitude-asc);
- `catalog`, a catalogue id with main as the default; `contributor`; `updatedafter`;
- `format=xml|text` and `nodata=204|404`.

`version`, `application.wadl`, `catalogs` and `contributors` are there too. Reading follows the same rules as the
events API: a catalogue the caller may not read is refused, and rejected or deleted events are left out.

The QuakeML is QuakeML 1.2 BED and validates against the official schema. Each event carries:
- its origins, the preferred one first, with uncertainties, quality and evaluation mode and status;
- arrivals referring to picks, and picks with onsets and first-motion polarities;
- amplitudes, station magnitudes with their contributions (an excluded station has weight 0), and magnitudes;
- creation info: agency, author, time and version.

Resource identifiers are `smi:<authority>/<kind>/...`. The authority is set per deployment with
`EVENTS_QUAKEML_AUTHORITY`, so two observatories never mint the same identifier. Volcanic types map to QuakeML event
types. The local code and its name stay in the event's description, and duration, energy and the classifier's
suggestion go in comments. An imported event keeps its source agency and QuakeML type.

The catalogue does not store focal mechanisms yet. The picker computes them from P polarities while an analyst
works. The polarities themselves are exported on the picks, so a receiver can compute the same mechanism.

```python
from obspy.clients.fdsn import Client
c = Client("https://<console>/api/fdsnws", _discover_services=False,
           service_mappings={"event": "https://<console>/api/fdsnws/fdsnws/event/1"})
c.request_headers["Authorization"] = "Bearer " + token
cat = c.get_events(starttime="2026-11-01", endtime="2026-12-01", minmagnitude=1, includearrivals=True)
```

SeisComP reads the same QuakeML. `sccnv -i qml1.2:events.xml -o trunk:events.scml` converts it to SCML, and
`scdispatch -i events.scml` loads it into a SeisComP database. `fdsnws` in SeisComP can also proxy it.

## Events in: external catalogues

Another agency's events never go into the observatory's own catalogue. They go into an **external catalogue**: a
catalogue of kind `external` whose settings name the agency (`settings.source.agency`), optionally its FDSN event
service (`settings.source.fdsnws`, a base URL), and the matching tolerances (`settings.match`: `time_s`,
`distance_km` and `magnitude`; the defaults are 10 s, 30 km and 1). No automatic application runs in it. Nobody
creates or copies events into it by hand.

An import is always previewed first, as a plan. It reads either an uploaded QuakeML document or a query of the
source's fdsnws-event for a period and a circle around the volcano's summit (150 km by default). The plan says
which events are new, which change an event already imported (matched by the source's public id), which are
unchanged and which are skipped (no origin, a bad value). It also matches every incoming event with a local
catalogue (main by default) by origin time, epicentral distance and magnitude. A local event without an origin is
compared at its first arrival with the incoming event's predicted P arrival at the summit. Applying the plan needs
the reviewer role on the external catalogue. Each event keeps its source: agency, public id, the query URL or file
name, and who imported it and when.

The typical use is to pull a regional agency's tectonic events around the volcano and lay them over the local
catalogue. Picker → Catalogues → *external catalogue* → Compare with main draws both on a map and a time axis, with
the matched pairs joined. `GET /v1/catalogues/{id}/match` serves the same comparison to scripts.

From SeisComP, export events as QuakeML and import the file:

```sh
scxmldump -d <db> -E <eventID> -PAMF -o event.scml     # or -fp with an event list
sccnv -i trunk:event.scml -o qml1.2:event.xml
# upload event.xml in Picker → Catalogues → <external catalogue> → Import
```

Fetching from a source refuses addresses on private networks, so an import cannot be used to reach inside the
platform. A development stack that imports from its own services sets `EVENTS_IMPORT_ALLOW_PRIVATE=true`.

## Checking it

`scripts/e2e/exchange.sh` runs the round trip on a running stack. It reads stations and events through FDSN with
curl and, when it is installed, ObsPy. It then imports the main catalogue's own QuakeML into an external catalogue
and compares the two. The ObsPy checks are in `scripts/test/conformance/test_exchange_obspy.py` and
`scripts/test/conformance/test_stationxml_obspy.py`. They are skipped without ObsPy.
