# Notebooks

Researchers open **Notebooks** in the console and get a JupyterLab of their own. Their notebooks read and write the
platform's data through its APIs, with their own access, and reach nothing else.

## For researchers

- **Open Notebooks** in the console. The first time, your server takes a minute to start.
- **Your home folder** keeps your work between sessions. `starters/` holds examples: stations and waveforms, RSAM and
  a spectrogram, a catalogue and its seismicity, picking into your own catalogue.
- **Reading data** needs no set-up:

  ```python
  from kaldera import Client

  c = Client()
  inv = c.get_stations(level="channel")
  st = c.get_waveforms("XX", "ST01", "*", "HHZ", "2026-12-01T00:00:00", "2026-12-01T01:00:00")
  ```

  You see what you see in the console: the stations, catalogues and events you may read, and you pick only where
  you may pick.
- **Keep the console open** while you work. It renews your notebook's access every 45 minutes. If it was closed for
  over an hour, calls fail with a message to reopen Notebooks; open it and run the cell again.
- **Idle servers stop** after an hour. Your files stay.
- **Packages:** the image has the SDK, ObsPy, NumPy, SciPy, pandas and Matplotlib. Your server has no internet
  access, so ask the platform team to add a package to the image.

## Who may use it

Notebooks is an app like any other: people need `app_user` on `app:notebooks`, given to a person or a group in Identity & access. The **External researcher** preset includes it. What a notebook may do is the overlap of what its person
may do and what the Notebooks app declares (`console/apps/notebooks/src/index.tsx`): reading stations, streams,
waveforms, events and catalogues, and picking in catalogues.

## Isolation

| | |
|---|---|
| One server per person | its own container, unprivileged, no capabilities, read-only root, no service account token |
| One home per person | a volume of its own (10 GiB in the cluster); no other volume is mounted |
| Network | only the console's `/api` proxy, the hub's API and DNS; no databases, OpenFGA, OpenBao, Kafka, other servers or internet |
| Token | not in the server's environment; the SDK asks the hub for the person's current token |
| Resources | CPU and memory by group (`NOTEBOOKS_LIMITS`), a namespace quota, idle servers stopped |

**Sign-in.** The hub has its own origin, because notebook output can run any HTML and JavaScript, which on the
console's origin could act with the console's session. The console frames the hub; the hub's sign-in page asks the
console for a token by `postMessage` (each side accepts only the other's origin) and posts it to the hub as JSON. The
token is exchanged for the audience `notebooks`, which the hub checks with IAM (`GET /v1/me`). The hub signs the
person in under their email and keeps the token in its encrypted auth state. The console hands over a new token
before the old one expires, in a hidden frame. A server reads the current token from `GET /hub/api/kaldera/token`
with its own hub API token (`deploy/notebooks/hub/kaldera_hub.py`). Unattended processing belongs in an
application with its own service principal, since a notebook loses access within the hour once the console closes.

`make e2e-notebooks` checks all of this on this machine with a real sign-in as the external researcher.

## Running it locally

With the demo running (`scripts/local/demo.sh up`):

```sh
make notebooks-up      # builds the images, starts JupyterHub on :8000 and the platform proxy
make e2e-notebooks     # unit tests, then the end-to-end check
make notebooks-down    # stops the hub and every server; home volumes are kept
scripts/local/notebooks.sh reset   # also removes the hub's database and every home volume
```

Locally, servers are Docker containers on an internal network (`kaldera-notebooks`) whose only other members are
the hub and a proxy that forwards `/api/<service>/` to the services. Docker cannot cap a local volume's size, so the
10 GiB home limit applies in the cluster only.

## In the cluster

- **The hub** is in the platform namespace (`deploy/k8s/base/notebooks`): one replica, its state on a volume, the
  auth-state key from OpenBao at `notebooks/hub` (`crypt-key`, 64 hex characters).
- **People's servers** are in `kaldera-notebooks` (`deploy/k8s/notebooks`, ArgoCD application `notebooks`): Pod
  Security `restricted`, default-deny network policies, a quota, and a Role that lets the hub manage only pods and
  volume claims there.
- **The host** is `notebooks.<domain>` (the office overlay's ingress). Build the console with
  `VITE_NOTEBOOKS_URL=https://notebooks.<domain>` so the app knows the hub and the console's security policy allows
  framing it.
- **Images:** `deploy/images/notebook-hub.Dockerfile` and `deploy/images/notebook.Dockerfile`, from the Harbor and
  PyPI mirrors.
