# Design rules

## Design system

`@openkaldera/ui`: a dark top bar, a light canvas, white panels with soft corners, blue primary actions.
Inter (variable) is the text face and JetBrains Mono the code face. Body text is 14px; nothing is set below 12px
(tested). The colours come from the kaldera mark (`console/public/kaldera-mark.svg`): the accent is its indigo
(`#3B5BDB`, periwinkle `#8FA3FF` in the dark theme), success its teal. The top bar is midnight in both themes and
has its own `chrome-*` tokens and a periwinkle focus ring, because the indigo accent is too dark to see on it.

| Need | Components |
|---|---|
| Page frame | `AppLayout`, `SideNavigation`, `BreadcrumbGroup` (the shell uses these) |
| Headings | `PageHeader` (registers its title for the breadcrumbs), `Header` |
| Copying and saving a chart | `FigureButton` (already in `ChartPanel`, `CardHeader`, `PanelSection` and `TimeSeriesChart`) |
| Full-height analysis page | `Workspace`, `ChartStack`, `FillHeight` |
| Panels and layout | `Container`, `SpaceBetween`, `ColumnLayout`, `KeyValuePairs`, `Tabs` |
| Lists | `Table`/`Th`/`Td`, `Pager` with `usePaged`, `When` for dates |
| Choosing | `Select` for one, `MultiSelect` for several, `ListFilter` with `textMatches` over a long list or table |
| Forms | `Field`, `inputClass`, `Checkbox`, `Toggle`, `Button` (primary, secondary, ghost, danger, loading) |
| Feedback | `Alert`, `Flashbar`, `Spinner`, `Loading`, `EmptyState`, `ErrorState`, `Dialog`, `Drawer` |
| Status | `Verdict`, `StatusBadge`, `StatusGlyph`, `Status`, `Badge`, `StatTile` |
| Data views | `TimeSeriesChart` (uPlot, canvas, loaded on demand), `Donut`, `Sparkline`, `GeoMap`, `FloorPlan`, `Pipeline`, `Timeline` |

Rules: one primary button per view; status always has a text label, never colour alone; colours come from semantic
tokens in `packages/ui/src/styles.css` (`bg-surface`, `text-fg-muted`, `text-bad`), and every text pair is checked
for WCAG AA contrast in both themes by a test (`packages/ui/src/contrast.test.ts`, which also checks control
boundaries, focus rings and indicators at 3:1).

Buttons come in `primary`, `secondary` (the default), `ghost`, `link`, `danger` (asks first) and `destructive` (the
solid confirmation inside that dialog), at `sm` 32 px, `md` 36 px and `lg` 44 px (the touch target). Links that act
as buttons use `buttonClass(variant, size)`. Focus is one 2 px accent ring offset 2 px, following each element's
shape.

Status has four values, `ok`, `late`, `stopped` and `unknown`, shown everywhere with colour, icon shape and text;
unknown is grey, never green. Anything time-based takes its state and wording ("3 sec behind", "stopped 12 min ago")
from `packages/ui/src/freshness.ts`: a waveform stream is late after 30 s and stopped after 120 s, a station heartbeat
after 90 s and 300 s, a gateway report after 15 s and 30 s. Changing a threshold there changes every app.

An operational page answers, top to bottom: are we blind anywhere, where and why, since when, and what next. It is
laid out as a verdict, an overview visual, a list, then detail. Places go on a map (`GeoMap`), the data path on a
`Pipeline` with the first failing hop marked, many similar things in a status matrix, change over time in a
sparkline or timeline. Raw counters, JSON and full timestamps stay in detail views and tooltips. The situation board
has a wall-display mode (`/overview?wall=1`) for office and post screens.

A page where someone changes settings and watches a chart is a `Workspace`: the bar with the title, station or
volcano and time range is always in view, detailed settings are in a side pane, charts take the height that is left
(`ChartStack` shares it and can enlarge one), and tables go in the pane underneath. Start with the few charts most
people need and let them turn on the rest. Title it with the menu's short name; the question it answers and a sentence of
explanation go in `about`, behind the info icon, so the bar stays one row. Do not repeat the menu's links as tabs while
the menu is open (`useSideNavigationShown`). Overviews, lists, forms and reports are read top to bottom and keep
scrolling.

A network can have a hundred stations and several hundred channels, so no page may assume a few. Never lay out one
button, checkbox or field per station: use `Select` (it gets a search box by itself above 12 options) or `MultiSelect`,
which take the space of one field however long the list is. Long lists and tables get a `ListFilter` and `usePaged`, with
the stations that need attention first. `StatusMatrix` brings its own search and "Problems only". A chart gives colours
to a few series, chosen or strongest, and draws the rest in grey. Try a new page with 100 stations.

Every chart can be copied as an image or saved as PNG (for slides) or SVG (editable, text stays text). `FigureButton`
redraws the nearest section, or element marked `data-figure-root`, in the light colours unless the reader turns that off,
and adds the page, the observatory and the UTC time under it. It appears by itself on a card that holds a chart. Mark what
belongs only on the screen (hints, readouts) with `data-figure-skip`, and a header's buttons with `data-figure-actions`,
which keeps the legend among them. A WebGL canvas must draw its frame when it gets `CAPTURE_EVENT`. Browsers allow
copying images only over HTTPS or on localhost; elsewhere the menu offers the downloads.

A page whose charts need interpreting gets a guide: help topics with `pages`, two to four short ones. Say what the
axes, colours and lines are, what a change usually means, and what else can cause it. Lists, forms and settings pages
do not need one; their help stays in the drawer.

Accessibility (WCAG 2.2 AA): skip link, landmarks, one h1 per page, visible focus, reduced motion, and the
WAI-ARIA patterns for menus, dialogs, tabs, tables and the command palette. Charts have a name, a text summary, a
keyboard cursor and a "View as table" switch.
