# platform/sdk

Client libraries for the platform's HTTP APIs, for applications, analysis and integrations. Code on a station talks
to the station agent instead, through `edge/sdk`.

- `python/` is the Python SDK (`kaldera`): waveforms and stations as ObsPy objects, derived streams, the event
  catalogue, telemetry, segment files and the registry. See `python/README.md`.
- Other languages go in `<language>/` when an application needs them.

Every SDK is checked against the OpenAPI specs in `contracts/openapi`, so a change to an API that a client uses fails
that client's tests. Generated code, if a language uses it, is committed so builds work in the air-gapped network.
