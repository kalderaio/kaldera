# Security policy

Kaldera runs in observatories that watch active volcanoes. Please report security problems privately, so they can be
fixed before they are public.

## Reporting a vulnerability

Don't open a public issue, discussion or pull request. On the repository's **Security** tab on GitHub, choose **Report a
vulnerability**. Only you and the maintainers can see the report.

Please include:
- the part affected (service, console app, edge agent, SDK or deployment files) and its version or commit;
- what an attacker could do, and what access they would need first;
- the steps to reproduce it, or a proof of concept.

Remove real credentials, personal data and station addresses from what you send.

## What happens next

We confirm the report, work on a fix with you, and agree when to publish the details. You are credited in the advisory
unless you prefer not to be.

## Supported versions

Kaldera has no stable release yet. Fixes go to the `main` branch only.

## Testing

Test only on installations you run yourself. Don't test against an observatory's live system: it may be in use for
warnings. The passwords, tokens and keys under `deploy/local/` and in `scripts/` are for local development, are public,
and are not a vulnerability by themselves. A way to make a production installation accept them is.
