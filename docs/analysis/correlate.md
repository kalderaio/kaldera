# Correlate

Correlate puts any of a volcano's measurements on one time axis, so that a person can see what moves together and
with what delay. A composition is kept as a **board** (for one volcano) or a **template** (for any volcano).

The console app is `console/apps/correlate`. It has no service of its own: the browser reads each measurement from the
service that owns it, with the rights of the person looking, and boards are stored by the observation log service
(`platform/internal/obslog/boards.go`, contract `contracts/openapi/obslog.yaml`, routes `/v1/boards`).

## A board

| Part | What it is |
|---|---|
| Lane | One drawing area with one vertical axis. Series of different units in one lane are each drawn from their lowest to their highest value; there is never a second axis. |
| Series | One measurement at one place, drawn as bars, a line or dots: as measured, as a running total, as the change since the start, or as the mean of the last 7 steps. It can be drawn some steps later or earlier. |
| Marks | Alert levels, eruptions, what observers saw and station visits, above the lanes. |
| Comparison | Another period of the same length laid over this one, dashed: the one just before, a year earlier, before an eruption, or from a chosen date. |
| Relationship | Two series, and the delay they are compared at. |
| Notes | Texts on a span of time, numbered on the board. |

Lanes share the height of the window, so a board of up to about six lanes needs no scrolling on a laptop.
Drag a series onto another lane to draw both there. Drag across the lanes, or hold Shift with the arrow keys on the
time cursor, to choose a span: zoom into it or write a note. Undo and redo are Ctrl or Cmd with Z, and with Shift and Z.
The board is saved as a picture from its download button and its values as CSV from the **More** menu.

## Measurements

Earthquake counts and energy by type, RSAM, reduced displacement, seismic velocity change, infrasound explosions, tilt,
baselines, GNSS, EDM, SO₂ flux, gas ratios, thermal camera areas, radiative power, rain, and every other scalar stream
of the archive. A new sensor's stream appears by itself. A measurement the person may not read is not offered; on
a shared board its lane says so and the others are drawn.

Each step (hour, day or week in the volcano's time zone) holds one value: the sum of counts, energy and rain, the
median of RSAM, reduced displacement and gas ratios, the highest temperature and radiative power, and the mean of the
rest. Gaps stay gaps. By default windows of up to 14 days use hours and longer ones use days.

- A window is at most 366 days. Hours are refused beyond 31 days.
- RSAM comes from the archive's reduced series, which holds the least and greatest value of each piece of time. The
  middle of the two stands for the piece, so a daily value is close to, but not exactly, the median of all samples.
- Explosions count as zero when none were detected, also while the array was down.

## The relationship

The strength is Spearman's rank correlation, from -1 to 1. It is computed at every delay up to a quarter of the window
(at most 72 hours, 30 days or 12 weeks). The step still running is left out.

A relation is reported only when chance is an unlikely explanation:

- Neighbouring steps resemble each other, so the number of steps is reduced to the independent ones they are worth
  (Bartlett). The panel shows both numbers.
- Trying many delays or pairs finds matches by chance, so the threshold of 5% is divided by their number (Bonferroni).
- Either the values or their changes from step to step may show it, and the threshold is halved for having two chances.
- Fewer than 20 steps with both measured give no answer.

The panel warns when both series only drift through the period, when a daily measurement is compared by the hour, and
when rain is measured but not on the board. It never says that one causes the other.

What it does not do: a relation that comes and goes within the window (a moving correlation), more than two series at
once, or a forecast.

## Boards and templates

A new board belongs to the person who made it and only they see it, until they share it. Everyone who can open the app
can then open and copy it; its owner and reviewers can change it. Two people saving the same board do not overwrite
each other: the second is told, and can save a copy.

A template keeps the lanes, styles, pair and length of time, without the volcano, dates, comparison or notes. At
another volcano, each series goes to the same station if there is one, otherwise to the one in the same place of the
list, counted from the summit outwards. What that volcano does not measure is named and left out. Five templates are
built in (`console/apps/correlate/src/model/templates.ts`).

| Permission | Who | What |
|---|---|---|
| `obslog.boards.read` | viewer | Open boards that are shared |
| `obslog.boards.write` | contributor | Keep boards and templates, and share them |
| `obslog.boards.manage` | reviewer | Change or delete shared boards of others |

## Adding a measurement

Add one entry to `SOURCES` in `console/apps/correlate/src/api/sources.ts`: where it is measured, how to read it, its
unit and how a step's value is made. Add its label to both message files, and its permission to the app in
`console/apps/correlate/src/index.tsx`, then run `go run ./platform/tools/contractgen`.
