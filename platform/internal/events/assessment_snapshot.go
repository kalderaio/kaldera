package events

import (
	"context"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
)

// Snapshot is a report's evidence, computed from the catalogue and frozen when the report is published.
type Snapshot struct {
	ComputedAt  time.Time        `json:"computed_at"`
	Bin         string           `json:"bin"`
	Seismicity  Seismicity       `json:"seismicity"`
	Totals      Totals           `json:"totals"`
	Previous    PreviousTotals   `json:"previous"`
	Hypocentres HypocentreDigest `json:"hypocentres"`
	Alerts      []Alert          `json:"alerts"`
}

// Totals are the period's counts and energy (events not deleted and not rejected).
type Totals struct {
	Events  int            `json:"events"`
	EnergyJ float64        `json:"energy_j"`
	ByType  map[string]int `json:"by_type"`
}

// PreviousTotals are the same totals over the period of equal length just before, for comparison.
type PreviousTotals struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end"`
	Totals
}

// HypocentreDigest summarises the located events: how many, how deep, and the rows to draw.
type HypocentreDigest struct {
	Located       int          `json:"located"`
	DepthMinKm    *float64     `json:"depth_min_km"`
	DepthMedianKm *float64     `json:"depth_median_km"`
	DepthMaxKm    *float64     `json:"depth_max_km"`
	Rows          []Hypocenter `json:"rows"`
}

const (
	maxSnapshotHypocentres = 500
	maxSnapshotAlerts      = 200
)

// ComputeSnapshot gathers the evidence for a report over [start, end).
func (s *Store) ComputeSnapshot(ctx context.Context, v Volcano, kind string, start, end time.Time, now time.Time) (Snapshot, error) {
	snap := Snapshot{ComputedAt: now.UTC(), Bin: "day", Alerts: []Alert{}}
	if kind == "daily" {
		snap.Bin = "hour"
	}
	var err error
	if snap.Seismicity, err = s.Seismicity(ctx, v, start, end, snap.Bin, SeismicityFilter{}); err != nil {
		return snap, err
	}
	if snap.Totals, err = s.totals(ctx, v.ID, start, end); err != nil {
		return snap, err
	}
	pStart := start.Add(-end.Sub(start))
	snap.Previous.Start, snap.Previous.End = pStart.UTC(), start.UTC()
	if snap.Previous.Totals, err = s.totals(ctx, v.ID, pStart, start); err != nil {
		return snap, err
	}
	hs, err := s.Hypocenters(ctx, Main, v.ID, start, end, nil, nil, "", false)
	if err != nil {
		return snap, err
	}
	snap.Hypocentres = digest(hs)
	rows, err := s.db.Query(ctx, `SELECT `+alertCols+` FROM alerts WHERE volcano = $1 AND started_at < $3
		AND (resolved_at IS NULL OR resolved_at >= $2) ORDER BY started_at LIMIT $4`, v.ID, start, end, maxSnapshotAlerts)
	if err != nil {
		return snap, err
	}
	as, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Alert, error) { return scanAlert(r) })
	if err != nil {
		return snap, err
	}
	if as != nil {
		snap.Alerts = as
	}
	return snap, nil
}

func (s *Store) totals(ctx context.Context, volcano string, start, end time.Time) (Totals, error) {
	t := Totals{ByType: map[string]int{}}
	rows, err := s.db.Query(ctx, `SELECT type, count(*), coalesce(sum(energy_j), 0) FROM events WHERE catalogue = 'main' AND volcano = $1
		AND deleted_at IS NULL AND evaluation_status <> 'rejected' AND time >= $2 AND time < $3 GROUP BY type`, volcano, start, end)
	if err != nil {
		return t, err
	}
	defer rows.Close()
	for rows.Next() {
		var typ string
		var n int
		var e float64
		if err := rows.Scan(&typ, &n, &e); err != nil {
			return t, err
		}
		t.ByType[typ] = n
		t.Events += n
		t.EnergyJ += e
	}
	return t, rows.Err()
}

func digest(hs []Hypocenter) HypocentreDigest {
	d := HypocentreDigest{Located: len(hs), Rows: hs}
	if d.Rows == nil {
		d.Rows = []Hypocenter{}
	}
	if len(hs) == 0 {
		return d
	}
	depths := make([]float64, len(hs))
	for i, h := range hs {
		depths[i] = h.DepthKm
	}
	sort.Float64s(depths)
	lo, mid, hi := depths[0], depths[len(depths)/2], depths[len(depths)-1]
	d.DepthMinKm, d.DepthMedianKm, d.DepthMaxKm = &lo, &mid, &hi
	if len(d.Rows) > maxSnapshotHypocentres { // the newest, which matter most at the end of the period
		d.Rows = d.Rows[len(d.Rows)-maxSnapshotHypocentres:]
	}
	return d
}
