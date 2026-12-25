# services

Applications that run beside the platform. Each folder is one deployable unit with a `service.yaml` manifest. Each
runs as its own principal, `service:<name>`, and calls only the permissions its manifest declares, with grants for the
data and catalogues it works on.

## Analysis applications

Python, `layer: applications` in their manifests; ports and guides are in
[services and data flow](../docs/architecture/overview.md). The automatic ones follow the `main` catalogue, and any
other catalogue that turns them on in its settings.

| Folder | What it does |
|---|---|
| `detector/` | Automatic events: STA/LTA per vertical channel and a network coincidence, from SeedLink, into `main`. |
| `mlpicker/` | A second automatic detector: P and S picks from PhaseNet, merged with the detector's events. |
| `magnitude/` | Amplitudes, local and duration magnitude, and seismic energy for each catalogue event. |
| `locator/` | Hypocentres: NonLinLoc in each volcano's layered model (homogeneous grid search as the fallback), pick association, GrowClust relocation; an HTTP API for analysts' trial locations. |
| `classifier/` | A suggested type for each catalogue event, from waveform measures by rules or a trained model. |
| `rsam/` | 1-minute RSAM per vertical channel, published as a derived stream per station. |
| `spectral/` | 1-minute SSAM bands, Frequency Index and DSAR per station, published as derived streams. |
| `deformation/` | Ground deformation over HTTP: daily GNSS positions with PRIDE PPP-AR, velocities, baselines, tilt, EDM, Mogi models. |
| `similarity/` | Waveform similarity over HTTP: multiplet families by cross-correlation, template matching into the catalogue, family-rate alarms. |
| `momenttensor/` | Moment tensors over HTTP: waveform inversion in each volcano's layered model, posted to the event, with the waveform fits. |
| `forecast/` | Forecasting tools over HTTP: inverse-rate failure forecasts with hindcast skill, ambient-noise dv/v by stretching. |
| `asl/` | Amplitude source location over HTTP, and reduced displacement per station as derived streams. |
| `thermal/` | Thermal monitoring over HTTP: ROI temperatures from thermal cameras, satellite hotspots, InSAR imports. |
| `infrasound/` | Infrasound over HTTP: array processing, explosions into the catalogue, dome and rockfall tracking on camera stills. |

## Starting a new service

| Folder | What it is |
|---|---|
| `_template/` | Starting point for a new service. Not deployed. |

What services share lives in the Python SDK (`platform/sdk/python/kaldera`), which every image already includes, not in
each service: `kaldera.runtime` for the ones that follow data, `kaldera.service` for the ones with an HTTP API. Such a
service subclasses `Routes` for its API and `PgPool` for its store, and gives `Migrations` its SQL files.

To add a service, copy `_template/` and follow its README. `scripts/local/demo.sh up` runs the analysis applications
locally against the demo stack.
