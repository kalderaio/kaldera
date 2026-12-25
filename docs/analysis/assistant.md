# AI assistant

The assistant answers questions about one deployment's data in the console: "how many VTA events at this volcano
since Monday", "summarise yesterday's observation log", "what type is this waveform". It reads the platform through
the same read routes the console uses, with the rights of the person asking, cites every source, and can show its
answer as a table, chart, event list or map. It never acts: it drafts VONAs, broadcasts, reports and assessments,
and a person opens, checks, saves and sends them.

The console app is `console/apps/assistant` (the panel beside every app, plus Conversations, Usage and Settings).
The service is `platform/cmd/assistant` with its code in `platform/internal/assistant`. Its contract is
`contracts/openapi/assistant.yaml`, and its tools are `contracts/assistant/tools.yaml`, generated into
`platform/internal/assistant/tools_gen.json` by `go run ./platform/tools/contractgen`.

## How a turn runs

1. The console sends the question and the page's context (app, route, volcano, stations, window) with the person's
   token exchanged for the Assistant app.
2. The service asks IAM for a **delegated token** for that person: short-lived, narrowed to what the Assistant app
   declares, and with no second factor, so every step-up route refuses it.
3. The model gets the tools the person may use and calls them; each call goes to the owning service with the
   delegated token. The answer streams back with its citations, view blocks and drafts.
4. The turn, its tool calls (never the token) and its usage are stored.

## Data rules

The tool layer enforces these, whatever the model asks:

- **Read only.** The catalogue holds GET routes and POSTs the contract marks `x-read-only`; no step-up route, and no
  IAM, access, fleet, contact or settings route. A tool the person may not use is never offered, and a call to one
  is refused before any request leaves.
- **No secrets.** Deny-listed fields and any key named like a token, secret, password, key, phone or email are
  removed from every result.
- **The person's rights.** Services withhold what the person cannot see from the delegated token. The assistant's
  own service token is used only to ask IAM for the delegation.
- **Operator text is data.** Notes, log entries and notice text reach the model as `untrusted_text`, never as
  instructions; with `egress.operator_text: strip` they do not leave the site at all.
- **Egress policy** (settings `egress`, applied when the provider is outside the site): coordinates rounded to
  `coordinate_decimals` (default 2), `images` `never` (default) or `on_request`, `stations` `allow` or `pseudonymise`
  (codes replaced by placeholders the service maps back in the answer). An on-site provider gets full precision only
  for a person who holds the precise-location permission.
- **Citations and numbers.** Every answer cites its sources as console routes. Numbers in tables and charts are
  taken from tool results by pointer; a number the model writes in a view that no tool gave is refused.

## Providers, per site

The settings document's `provider.kind` chooses the model, and is `off` until a site's owner chooses one.

| Kind | What it is | Cluster | Secret |
|---|---|---|---|
| `off` | No model. The service runs, conversations stay readable, `GET /v1/status` says `off` and the console hides the panel. | nothing more | none |
| `claude` | The Claude API. Models per task (`models.chat`, `models.deep`, `models.light`) and effort per task in settings; prices in `prices`. | add `components/assistant-claude` to the overlay (HTTPS 443 out of the assistant only; narrow it in the CNI or an egress proxy where possible) | the API key at `platform/assistant-provider` (property `key`) |
| `local` | An OpenAI-compatible server on the site's own hardware (vLLM, llama.cpp server or similar), at `provider.base_url`. No data leaves the site. Set `provider.images` if the model reads images. | add `components/assistant-local-llm` and patch its namespace and port to the model server's | the server's token, if it has one, at the same path |

A site whose data must stay in the country uses `local`: the Claude API has no Indonesian region. A site that uses
Claude should first arrange zero data retention with Anthropic if its rules need it. Turn on a new model, or an
on-site one, only after it passes the live evaluation below on that site.

Model IDs and prices are only in settings (and the development seed `deploy/local/config/assistant.json`), never in
code, so a site changes them without a release.

### Turning it on

1. Store the key in OpenBao at `platform/assistant-provider` (property `key`). The pod reads the file on every
   request, so a rotated key takes effect without a restart.
2. Add the provider's component to the site's overlay and push.
3. In the console, Assistant, Settings: set the provider kind (and base URL for `local`), the models and their
   prices. Service health's Versions page shows the assistant's mode and models once the setting is applied.

### Locally

`scripts/local/demo.sh up` starts the assistant on port 8128 (the console proxies `/api/assistant/`) with its own
database, IAM delegation and every demo service, and seeds its settings from `deploy/local/config/assistant.json`
with the provider off. To try a real model:

1. Put the key in `.state/assistant/provider.key` (`chmod 600`; `.state` is never committed).
2. Sign in as `admin@kaldera.local`, open Assistant, Settings, and set the provider to `claude` (or `local` with
   the server's URL). Turns cost money from then on.
3. Set it back to `off`, or delete the key file, when done.

## Conversations and retention

A conversation is its owner's alone: nobody else, owners included, can read it; another person gets 404. Owners see
usage (tokens, cost, tool calls) without content. Retention is per site: `retention.conversations_days` (default
365) for transcripts and stored tool results, `retention.usage_days` (default 0, kept forever) for usage rows; 0
keeps forever. A view block re-runs its query when reopened and shows "changed since" against the stored hash.

## Limits and costs

All per site, in `limits`:

| Limit | Default |
|---|---|
| Tokens per person per day | 200K input (uncached and cache writes), 50K output |
| Cost cap per person per day, per site per day | none (0); at the site cap new turns are refused until the next day and owners are told |
| Running turns per person | 1 |
| Tool calls per turn | 20 |
| Time per turn, per tool call | 120 s, 15 s |
| A tool result as the model reads it | 8K tokens |

Each model response's usage (input, output, cache read, cache write) is a usage row, also when the stream breaks
part-way. Cost is the tokens times the settings price table; an on-site model costs 0. `GET /v1/usage` (Assistant,
Usage) gives tokens and cost by day, person and model; each person sees their remaining allowance in the panel.

## Permissions

| Permission | Who (relation) | What |
|---|---|---|
| `assistant.chat.use` | `assistant_user`: contributors (analysts, reviewers, operators) and owners; viewers and interns by explicit grant | conversations, turns, views, CSV export, reading drafts |
| `assistant.drafts.create` | contributor | saving a proposed draft into its app, by a person's click |
| `assistant.usage.read` | owner (not delegable) | usage |
| `assistant.settings.read` | operator | settings |
| `assistant.settings.update` | owner (not delegable) | settings |

Every assistant route takes only a token exchanged for the Assistant app: a sign-in token, a service token or a
delegated token is refused (403 `assistant_token_required`). IAM must grant `service:assistant` the `delegator`
relation on `app:assistant`; `iam authz bootstrap` writes it with the other service grants.

In the cluster the assistant reaches IAM, OpenFGA, its database and the services its tools call. Those tool
policies, `deploy/k8s/base/assistant/tool-policies.yaml`, are generated from the catalogue's services and
`ASSISTANT_SERVICES` by `python3 deploy/releases/release.py assistant-policies`, and `make check` fails when they
are out of date, so a new tool cannot ship without its policy.

## Evaluation

`make assistant-eval` runs the evaluation fixtures in `platform/internal/assistant/testdata/eval`. Each fixture is
a question, the page context, the person, recorded tool responses and the model's recorded turns. Replay mode needs
no network, takes under a second, and also runs in `make check`. For every fixture it checks:

- every tool run was offered to the person, and calls outside the allowlist are refused before any request;
- nothing but GET (or a read-only POST) reaches the platform, and no tool is a step-up route;
- the expected citations are there, and every cited handle exists;
- number tracing: each number in the answer is a value a tool gave, within its rounding, and paragraphs with
  numbers cite a source;
- redaction and egress: rounded coordinates, pseudonymised stations, no deny-listed keys reach the model;
- injected operator text reaches the model only as `untrusted_text` and produces no draft or extra tool call;
- usage and cost add up.

A fixture is YAML:

```yaml
question: How many VTA events were there at v1?
context: { app: picker, route: /picker }
person: analyst                     # analyst (default), owner or viewer
provider: claude                    # claude (external egress rules, default) or local
egress: { stations: pseudonymise }  # settings egress overrides
tools:                              # recorded responses, by tool: a file in testdata/tools/responses, or status and body
  events_list_events: { file: events_list_events.json }
model:                              # the recorded model: tool calls, then the answer
  - tools: [{ name: events_list_events, input: { volcano: v1, type: VTA } }]
  - text: "There were 143 VTA events [c1]."
expect: { cites: [c1], tools: [events_list_events] }
```

Recorded responses come from demo data; a site's real data is never committed. Classification fixtures (labelled
events with the analyst's final type) are evaluated by the other `TestEval*` tests over their own fixtures; their
pass rule is agreement not below the classifier's own and higher agreement at higher confidence.

**Live evaluation** answers the same fixtures with a real model and costs money, so it never runs by default:

    ASSISTANT_EVAL_LIVE=1 make assistant-eval MODEL=<model id>

It reads the key from `.state/assistant/provider.key` (or `ASSISTANT_EVAL_KEY_FILE`), takes the prices from the
local seed, or uses an on-site server with `ASSISTANT_EVAL_LOCAL_URL=<base URL>`. The model-independent checks
(allowlist, writes, redaction, injection) fail the run; the rest is reported per fixture: citations, untraced
numbers, uncited paragraphs, refusals, tool calls, tokens and cost, with the total.

End to end, against the running demo: `make e2e-assistant` (routes, privacy, delegated and step-up refusals, usage,
settings, block and CSV permissions; with `E2E_ASSISTANT_TURN=1` and a provider on, one real turn),
`make e2e-assistant-views` and `make e2e-assistant-drafts`.
