# Planner

The Planner keeps the observatory's work: everyday tasks, field survey plans with their approval and their pages, and
recurring maintenance of the stations, posts and equipment in the registry. The console app is
`console/apps/planner`. The service is `platform/cmd/planner` with its code in `platform/internal/planner`, and its
contract is `contracts/openapi/planner.yaml`.

## What it holds

| Thing | What it is |
|---|---|
| Task | Work with a status, priority, people, dates, checklist, links, comments, time log and activity. It may belong to a plan, a schedule or a parent task, wait for other tasks (in any plan), and repeat. |
| Survey plan | A campaign that moves draft → proposed → approved → in progress → done. The person who submits a plan cannot approve it. Approval fixes the baseline dates, so slip shows. |
| Page | A Markdown page of a plan, such as a briefing, field notes or a report. Each save keeps the earlier version, and a save from a stale version is refused. |
| Schedule | Recurring maintenance at one registry place, and optionally on one asset or instrument there. |
| Task template | A kind, priority, checklist, estimate and repetition to start a task from. |
| View | Saved task filters. A view is personal, or shared with everyone. |
| Notification | Assignment, mention, comment and plan decision. |
| Activity | Every change, newest first. |

## Using the console

**Today** lists your work once, by urgency: overdue, due today, in progress, blocked, and the next 7 days. Beside it are
what others wait for from you, your week and its load, maintenance that is due, and the active plans.

**Tasks** has four views of the same tasks: List, Board, Calendar and Timeline. They share one row of filters, and the
filters stay when you change view. "Filters" opens the rest: people, station, kind, priority, due date and plan. A set
of filters can be saved as a view.

- **Open a task:** on a screen at least 1024 px wide, a task opens in a panel beside the page, so the list stays in
  place. The address then names the task (`?task=`), so the link can be shared. "Open as a page" shows it alone. On a
  smaller screen the task always opens as a page.
- **Change its status:** click the status icon on its row, or drag its card on the board. Marking a task as blocked asks
  for the reason.
- **Move its due date:** drag it to another day in the calendar, or edit the date in the task. When a day holds more
  than fits, "+N more" opens that week.
- **Look at other dates in the timeline:** scroll sideways or drag the row of dates. The days go on past the tasks in
  both directions, up to about two years. "Today" goes back. The Roadmap and a survey plan's timeline work the same
  way; they open with the whole period in view where it fits.

| Key | What it does |
|---|---|
| `N` | Add a task |
| `J`, `K` | Open the next or previous task beside the page |
| `Esc` | Close the open task |
| `/` | Search, in the task views |
| `.` | Open the command palette |

**Survey plans** shows the plans as cards, or all of them on one timeline under Roadmap.

**Maintenance** lists the schedules with the most urgent first. The numbers at the top filter by state, and the tiles
beside the list show each station's state and filter by station. "On-time record" shows how punctual past visits were.

## The registry link

Tasks name stations (by code), places (site ids) and equipment (asset or instrument ids). A schedule is at one place
and may be about one piece of equipment there. The service checks every reference against the registry's network
document, read with its own token (`service:planner`, a viewer of the platform). It refuses a reference the registry
does not know (400). It refuses an asset that is not at the schedule's place (400). When the registry cannot be
reached, it refuses the change (503), because a reference it cannot check could name nothing.

When someone records a visit, or finishes a schedule's task, the service also adds a `maintenance` entry to the
registry's record:
- on the asset itself, when the work is on an asset;
- otherwise on the place, naming the instrument in `concerns`.

The entry is written **as the person who recorded the visit**: the service forwards their token. The registry decides
whether they may write records there (`registry.records.write`, operator of the place), and its hash-chained change
log names them. The visit stands in the planner either way, and `registry_status` on the visit says what happened:
`recorded`, `forbidden`, `unavailable`, `failed`, or `skipped` (no registry place, or the person chose not to). The
Assets and Stations apps show a small Maintenance panel (next due, last done, open tasks) to those who hold
`planner.maintenance.list`.

## Who may do what

Permissions are on the platform (the `planner.*` section of `contracts/authz/permissions.yaml`):
- viewers read;
- analysts and operators both work on tasks, write pages and record visits (the `contributor` relation);
- operators also plan, edit schedules and people, and delete;
- reviewers approve.

The caller is always the person the token names, and nothing in a request body can change that. The people told
about a submitted plan are the holders of `planner.plans.approve`. They are found by checking, in OpenFGA, the people
IAM lists with roles on the platform and the people in the directory.

## People

The directory is the planner's own profile of each person: team, title, weekly capacity and absences. People join it
when IAM lists them with a role on the platform (synced every `PLANNER_JOBS_EVERY`), or when they first change
something.

## Jobs

Every `PLANNER_JOBS_EVERY` (default 15 minutes), the service:
- opens the task of each schedule with `auto_open_days` that is that close to due;
- syncs the people directory from IAM.

## Running it

- **Locally:** `scripts/local/demo.sh up` creates the database, issues the planner's token, runs `planner seed` (idempotent:
  it adds what is missing and keeps what people changed), and starts the service on :8112.
- **Tests:** `go test ./internal/planner/` runs on an in-memory store. Set `TEST_POSTGRES_URL` to run on Postgres,
  and `TEST_OPENFGA_URL` to check against a real OpenFGA.
- **End to end:** `make e2e-planner` runs against the demo, with real sign-ins.
- **In the cluster:** `deploy/k8s/base/planner`. A migration Job runs first, then two replicas run with
  `PLANNER_MIGRATE=check`. The secrets are `planner-database` and `planner-service-token`, an IAM service token for
  `service:planner` stored in OpenBao at `platform/planner-service-token`. Grant it viewer on the platform.

Every change is serialised by one Postgres advisory lock, because the rules span documents (dependency cycles,
a schedule's open task). The planner's volume of changes is small.
