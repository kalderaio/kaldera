package events

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// Seismicity is the body of GET /v1/seismicity: counts and energy per type per bin, bins in the volcano's zone.
type Seismicity struct {
	Volcano  string               `json:"volcano"`
	TimeZone string               `json:"timezone"`
	Bin      string               `json:"bin"`
	Bins     []time.Time          `json:"bins"` // each bin's start, with the zone's offset
	Types    []string             `json:"types"`
	Counts   map[string][]int     `json:"counts"`
	EnergyJ  map[string][]float64 `json:"energy_j"`
	Total    struct {
		Counts  []int     `json:"counts"`
		EnergyJ []float64 `json:"energy_j"`
	} `json:"total"`
	// Largest is the event with the largest magnitude in the window and filters, or null.
	Largest *Brief `json:"largest"`
	// AwaitingReview counts automatic, preliminary events (a detector's, not yet looked at).
	AwaitingReview int `json:"awaiting_review"`
}

// Brief is an event in one line: enough to name it and link to it.
type Brief struct {
	ID            string    `json:"id"`
	Time          time.Time `json:"time"`
	Type          string    `json:"type"`
	Magnitude     float64   `json:"magnitude"`
	MagnitudeType string    `json:"magnitude_type"`
}

// SeismicityFilter narrows the counts: types, statuses (default: all but rejected) and evaluation mode.
type SeismicityFilter struct {
	Catalogue string // default main
	Types     []string
	Statuses  []string
	Mode      string
}

// where is the filter's SQL after the window, its arguments numbered from next.
func (f SeismicityFilter) where(next int) (string, []any) {
	sql := ""
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		sql += fmt.Sprintf(cond, next+len(args)-1)
	}
	if f.Catalogue == "" {
		f.Catalogue = Main
	}
	add(" AND catalogue = $%d", f.Catalogue)
	if len(f.Types) > 0 {
		add(" AND type = ANY($%d)", f.Types)
	}
	if len(f.Statuses) > 0 {
		add(" AND evaluation_status = ANY($%d)", f.Statuses)
	} else {
		sql += " AND evaluation_status <> 'rejected'"
	}
	if f.Mode != "" {
		add(" AND evaluation_mode = $%d", f.Mode)
	}
	return sql, args
}

const maxBins = 10_000

// bins returns the starts of the day or hour bins in loc that overlap [start, end).
func bins(start, end time.Time, bin string, loc *time.Location) []time.Time {
	s := start.In(loc)
	var t time.Time
	if bin == "day" {
		t = time.Date(s.Year(), s.Month(), s.Day(), 0, 0, 0, 0, loc)
	} else {
		t = time.Date(s.Year(), s.Month(), s.Day(), s.Hour(), 0, 0, 0, loc)
	}
	var out []time.Time
	for t.Before(end) && len(out) <= maxBins {
		out = append(out, t)
		if bin == "day" {
			t = t.AddDate(0, 0, 1)
		} else {
			t = t.Add(time.Hour)
		}
	}
	return out
}

// wallKey identifies a bin by its wall-clock start, as PostgreSQL's date_trunc of a local time returns it.
func wallKey(t time.Time) [4]int { return [4]int{t.Year(), int(t.Month()), t.Day(), t.Hour()} }

// Seismicity counts the catalogue's events (not deleted, not rejected) per type and bin.
func (s *Store) Seismicity(ctx context.Context, v Volcano, start, end time.Time, bin string, f SeismicityFilter) (Seismicity, error) {
	types := f.Types
	out := Seismicity{Volcano: v.ID, TimeZone: v.TimeZone, Bin: bin, Counts: map[string][]int{}, EnergyJ: map[string][]float64{}}
	out.Bins = bins(start, end, bin, v.loc)
	if len(out.Bins) > maxBins {
		return out, invalid("too many bins; use day bins or a shorter range")
	}
	index := map[[4]int]int{}
	for i, b := range out.Bins {
		index[wallKey(b)] = i
	}
	cond, fargs := f.where(6)
	sql := `SELECT date_trunc($1, time AT TIME ZONE $2) AS b, type, count(*), coalesce(sum(energy_j), 0)
		FROM events WHERE volcano = $3 AND deleted_at IS NULL AND time >= $4 AND time < $5` + cond
	args := append([]any{bin, v.TimeZone, v.ID, out.Bins[0], end}, fargs...)
	rows, err := s.db.Query(ctx, sql+` GROUP BY 1, 2`, args...)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	n := len(out.Bins)
	out.Total.Counts, out.Total.EnergyJ = make([]int, n), make([]float64, n)
	for rows.Next() {
		var b time.Time
		var typ string
		var c int
		var e float64
		if err := rows.Scan(&b, &typ, &c, &e); err != nil {
			return out, err
		}
		i, ok := index[wallKey(b)]
		if !ok {
			continue
		}
		if out.Counts[typ] == nil {
			out.Counts[typ], out.EnergyJ[typ] = make([]int, n), make([]float64, n)
		}
		out.Counts[typ][i] += c
		out.EnergyJ[typ][i] += e
		out.Total.Counts[i] += c
		out.Total.EnergyJ[i] += e
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	if err := s.summarise(ctx, &out, v, out.Bins[0], end, f); err != nil {
		return out, err
	}
	all, err := s.Types(ctx)
	if err != nil {
		return out, err
	}
	out.Types = []string{}
	for _, t := range all { // in display order, those with events plus those asked for
		if out.Counts[t.Code] != nil || contains(types, t.Code) {
			out.Types = append(out.Types, t.Code)
			if out.Counts[t.Code] == nil {
				out.Counts[t.Code], out.EnergyJ[t.Code] = make([]int, n), make([]float64, n)
			}
		}
	}
	return out, nil
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}

// summarise adds the largest event and the count awaiting review, over the same window and filters.
func (s *Store) summarise(ctx context.Context, out *Seismicity, v Volcano, start, end time.Time, f SeismicityFilter) error {
	cond, fargs := f.where(4)
	base := `FROM events WHERE volcano = $1 AND deleted_at IS NULL AND time >= $2 AND time < $3` + cond
	args := append([]any{v.ID, start, end}, fargs...)
	var b Brief
	err := s.db.QueryRow(ctx, `SELECT id, time, type, magnitude, magnitude_type `+base+
		` AND magnitude IS NOT NULL ORDER BY magnitude DESC, time DESC LIMIT 1`, args...).Scan(&b.ID, &b.Time, &b.Type, &b.Magnitude, &b.MagnitudeType)
	switch {
	case err == nil:
		out.Largest = &b
	case !errors.Is(err, pgx.ErrNoRows):
		return err
	}
	return s.db.QueryRow(ctx, `SELECT count(*) `+base+` AND evaluation_mode = 'automatic' AND evaluation_status = 'preliminary'`, args...).Scan(&out.AwaitingReview)
}
