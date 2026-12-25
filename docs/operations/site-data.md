# Site data bundles

Much of an observatory's master data is entered by hand in the apps: the volcanoes and their tuning, who may do what
where, the on-call teams, the public warning contacts, the lahar rivers and gauges. A site data bundle holds all of it
as YAML files, one per area, so a second or third observatory can start from a reviewed copy instead of retyping it,
and every change to it goes through review in version control.

`sitedata` (`platform/cmd/sitedata`) exports a bundle from a running site, shows what an import would change, and
applies it area by area. It talks only to the services' APIs, the same routes the console uses, with the signed-in
person's own token: an import needs that person's permissions in every service it writes to, each service audits each
change under that person's name, and nothing writes to a database directly.

## The bundle

```
site/
  bundle.yaml        format, site name, export time, the areas in it
  platform.yaml      settings: observatory name, defaults, support, notice, sign-in policy
  volcanoes.yaml     area: volcanoes, kind: events.volcanoes, scopes: {volcano1: {...}}
  criteria.yaml
  alert-routing.yaml
  deformation.yaml   locations: included, restricted: [scopes.*.stations[].lon, ...]
  infrasound.yaml
  thermal.yaml       volcanoes: {...}, cameras: {<stream id>: {..., rois: [...]}}
  people.yaml        users, groups, bindings
  oncall.yaml        teams, rules
  broadcast.yaml     settings, channels, organisations, groups, contacts, suppressions, templates
  aviation.yaml      settings, recipients
  lahar.yaml         rivers, points, gauges, detectors
  gas.yaml           instruments, fumaroles, thresholds
```

| Area | Service | Holds |
|---|---|---|
| `platform` | iam | The observatory's name, defaults for new users, support contact, notice and sign-in policy. |
| `volcanoes` | events | The volcano settings documents (`events.volcanoes`). |
| `criteria` | alarms | The forecast rules: multi-parameter alarm criteria per volcano (`alarms.criteria`). |
| `alert-routing` | events | Where event alerts go (`events.routing`). A channel's `secret` is the name of a file in the secret store. |
| `deformation` | deformation | GNSS, tilt and EDM networks (`deformation.network`). |
| `infrasound` | infrasound | Arrays and their processing (`infrasound.arrays`). |
| `thermal` | thermal | Hotspot settings per volcano; calibration and regions of interest per camera. |
| `people` | iam | People (email, name, account expiry), groups and members, and each person's and group's bindings. |
| `oncall` | alarms | On-call teams with their rotation and escalation (the rota follows from them), and the alarm routing rules. |
| `broadcast` | broadcast | Sending policy, channel settings, organisations, groups, contacts with consent, suppressions and templates. |
| `aviation` | aviation | VONA settings and recipients. |
| `lahar` | lahar | Rivers with thresholds and warning setup, places along them, rain gauges and flow detectors. |
| `gas` | gas | Instruments, fumaroles and flux thresholds per volcano. |

Areas with a settings-document kind use that kind's export format, in YAML. The other areas hold records, written
with their fields in a fixed order. Records are matched between a bundle and a site by a natural key, never by the
ids a site generated: a river by volcano and name, a point or detector by river and name, a team, template or group
by name, a recipient or suppression by channel and address, a binding by principal, resource and role, a group or gas
instrument by its id. A contact is a person, and namesakes are common: a contact is matched by their first email
(compared in lower case), else their first phone (compared as E.164, so `0812…` and `+62812…` match), else their name.
A reference to another record is written as that record's key, such as `river: volcano1/Kali Gamma`,
`warning: {template: Lahar warning, groups: [Village heads]}` or `broadcast_contact: agus.salim@example.org`, and the
import resolves it to the site's id. A reference to a contact may also name them by any of their emails or phones, or
by name when no contact has that name as its key. A key must be unique: validation refuses two records with the same
key in a bundle, and a record whose key matches two records on the site is blocked; for contacts the message names
them and says how to tell them apart (give one an email or a phone). A reference that could be several contacts is
refused the same way.

`sitedata areas` lists the areas. The local demo's bundle, the settings documents its services are seeded from, is in
`deploy/local/sitedata/`.

## What a bundle never holds

- **Credentials.** No passwords, tokens, API keys or channel credentials: the services never return them, and
  validation refuses a bundle with a field named like one (`password`, `token`, `api_key`, `smtp_password`,
  `bot_token` and so on). After an import, set channel credentials in Broadcast → Channels.
- **Activity.** Alarms, notices, broadcasts, readings, overrides and swaps of the rota, handovers and history are not
  master data.
- **Server-managed fields:** ids, times, versions, counts, review states.

Station coordinates are restricted. An area that holds them says `locations: included` and lists the fields under
`restricted`. Exporting them needs `registry.network.readPreciseLocation` on the platform; without it the export stops,
and `-withhold-locations` leaves them out and marks the area `locations: withheld`. A withheld settings document cannot
be imported (it would erase the coordinates). In a withheld record area the import leaves the site's coordinates as
they are and cannot add a record that needs them.

## Export, review, import

Sign in with a second factor and keep the token in a file only you can read. For the local demo:

```sh
umask 077
scripts/local/mfa-signin.py http://localhost:5173/api/iam EMAIL PASSWORD |
  python3 -c 'import json,sys; print(json.load(sys.stdin)["token"])' > ~/.kal-token
export SITEDATA_URL=http://localhost:5173 SITEDATA_TOKEN_FILE=~/.kal-token
```

In production, `SITEDATA_URL` is the console's address. Then:

```sh
sitedata export site/                          # every area; -areas lahar,gas for some
sitedata validate site/                        # offline
sitedata import site/                          # a dry run: what would be added, changed or is blocked
sitedata import -areas broadcast -apply site/  # write one area
```

A dry run writes nothing. It prints each record or document to add (`+`) or change (`~`), with the changed fields
and their old and new values, and what is blocked (`!`) and why; `-v` also lists what only the site has, and `-json`
prints the plans for a script. An import never removes anything. Settings documents go through their service's own
import route, which validates and writes every scope in one transaction. Records are written one by one, areas in
dependency order (Broadcast before Lahar and Aviation, for example), and each area is planned again just before it is
applied, so it finds what the areas before it created. Running the same import twice writes nothing the second time.

Some things an import cannot do, and says so:

- **New people.** Signing in needs a password, which a bundle never holds. Create the person in Identity & access, then
  import again for their groups and bindings.
- **Template approval.** A new or changed template is a draft. Submit it in Broadcast; someone other than
  its last editor approves it.
- **Names only the person can change.** A person's display name is shown for review but not written.

### Second factor and step-up

Changing who may do what (group members and bindings) and the sign-in policy (`security.mfa`) needs a second factor
from the last ten minutes. When the
token's is older, the service refuses with `403 mfa_required`, and the import stops there with a message: sign in
again, write the new token to the file, and run the import again. It applies only what still differs.

### Validation in `make check`

`make check` runs the platform's tests, which validate every bundle under `deploy/` (any directory named `sitedata`
with a `bundle.yaml`): the format, known areas and fields, record keys present and unique, references that resolve
within the bundle, the coordinate markings, no credentials, and the volcano, routing and criteria documents against
the services' own validators. The deformation, infrasound and thermal documents are checked by their services in the
dry run. A test also checks that every field and route a bundle uses is in the services' contracts.
