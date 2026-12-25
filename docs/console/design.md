# Design rules

## Design system

`@kalderaio/ui`: a dark top bar, a light canvas, white panels with soft corners, blue primary actions.
Inter (variable) is the text face and JetBrains Mono the code face. Body text is 14px; nothing is set below 12px
(tested). The colours come from the kaldera mark (`console/public/kaldera-mark.svg`): the accent is its indigo
(`#3B5BDB`, periwinkle `#8FA3FF` in the dark theme), success its teal. The top bar is midnight in both themes and
has its own `chrome-*` tokens and a periwinkle focus ring, because the indigo accent is too dark to see on it.

| Need | Components |
|---|---|
| Page frame | `AppLayout`, `SideNavigation`, `BreadcrumbGroup` (the shell uses these) |
| Headings | `PageHeader` (registers its title for the breadcrumbs), `Header` |
| Panels and layout | `Container`, `SpaceBetween`, `ColumnLayout`, `KeyValuePairs`, `Tabs` |
| Lists | `Table`/`Th`/`Td`, `Pager` with `usePaged`, `When` for dates |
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

Accessibility (WCAG 2.2 AA): skip link, landmarks, one h1 per page, visible focus, reduced motion, and the
WAI-ARIA patterns for menus, dialogs, tabs, tables and the command palette. Charts have a name, a text summary, a
keyboard cursor and a "View as table" switch.
