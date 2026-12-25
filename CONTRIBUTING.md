# Contributing

Thank you for helping. Before you start:

## Your contributions

You keep the copyright in your contribution. By submitting it, you confirm that you have the right to contribute it, and
you license it under the licence of the directory it lands in (below). If you contribute as part of your job, check that
your employer agrees.

## Licences in this repository

| Path | Licence |
|---|---|
| everything not listed below | AGPL-3.0-only ([LICENSE](LICENSE)) |
| `contracts/`, `edge/sdk/`, `edge/driver/`, `edge/examples/`, `platform/sdk/python/`, `app-sdk`, `sdk`, `i18n` and `ui` in `console/packages/`, `console/apps/hello-world/`, `console/dev-apps/hello-iframe/` | Apache-2.0 (the `LICENSE` in each directory) |

Code under Apache-2.0 must not import code under the AGPL, except `edge/examples/`, which shows how to build an agent.

A contribution takes the licence of the directory it lands in. Don't copy code from elsewhere unless its licence
allows it, and say where it came from in the pull request. Code under GPL-incompatible or unclear licences can't be
accepted. Adding a dependency that a built image will contain means adding it to [THIRD_PARTY.md](THIRD_PARTY.md).

## Working on the code

[docs/getting-started](docs/getting-started/running.md) covers running the platform locally, the repository layout
and testing. Before a pull request:
- run `make check`, `make python-check` and the console's checks (`npm run typecheck` and `npm test` in `console/`);
- keep the changes focused, and describe what changed and why;
- leave out credentials, real station access details and personal data. Examples use `example.org` addresses and made-up
  names.

Report security problems privately, as [SECURITY.md](SECURITY.md) describes, not in an issue or a pull request.
