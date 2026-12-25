package storagestats

import (
	"sort"
	"time"
)

// Window is how many days ByDay covers.
const Window = 30

// growthDays is how many full days growth is averaged over.
const growthDays = 7

// Days turns bytes per day into the last Window days, oldest first, with empty days as zero; and the growth per day
// as the average of the last full days before today that have data (at most seven). Data from the future (a clock
// ahead at a station) counts as today.
func Days(byDay map[string]int64, now time.Time) ([]DayBytes, *float64) {
	today := now.UTC().Truncate(24 * time.Hour)
	first := today.AddDate(0, 0, -(Window - 1))
	out := make([]DayBytes, 0, Window)
	idx := map[string]int{}
	for d := first; !d.After(today); d = d.AddDate(0, 0, 1) {
		idx[d.Format(time.DateOnly)] = len(out)
		out = append(out, DayBytes{Day: d.Format(time.DateOnly)})
	}
	for day, b := range byDay {
		t, err := time.Parse(time.DateOnly, day)
		if err != nil || t.Before(first) {
			continue
		}
		if t.After(today) {
			t = today
		}
		out[idx[t.Format(time.DateOnly)]].Bytes += b
	}

	// The full days before today, back to the first day that has data: a store started three days ago grows by
	// what it gained in two full days, not by that spread over seven.
	var sum int64
	n := 0
	started := false
	for i := len(out) - 1 - growthDays; i < len(out)-1; i++ {
		if i < 0 {
			continue
		}
		if out[i].Bytes > 0 {
			started = true
		}
		if started {
			sum += out[i].Bytes
			n++
		}
	}
	if n == 0 {
		return out, nil
	}
	g := float64(sum) / float64(n)
	return out, &g
}

// SpreadMonth adds a month's bytes evenly over its days up to now (ClickHouse tables partitioned by month): an
// estimate, since the partition does not say which day each row belongs to.
func SpreadMonth(byDay map[string]int64, month time.Time, bytes int64, now time.Time) {
	start := time.Date(month.Year(), month.Month(), 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 1, 0)
	today := now.UTC().Truncate(24 * time.Hour)
	if end.After(today.AddDate(0, 0, 1)) {
		end = today.AddDate(0, 0, 1)
	}
	days := int(end.Sub(start).Hours() / 24)
	if days <= 0 {
		byDay[start.Format(time.DateOnly)] += bytes
		return
	}
	per := bytes / int64(days)
	rest := bytes - per*int64(days)
	for i := 0; i < days; i++ {
		b := per
		if i == days-1 {
			b += rest
		}
		byDay[start.AddDate(0, 0, i).Format(time.DateOnly)] += b
	}
}

// sortParts orders parts largest first, then by name.
func sortParts(ps []Part) {
	sort.Slice(ps, func(i, j int) bool {
		if ps[i].Bytes != ps[j].Bytes {
			return ps[i].Bytes > ps[j].Bytes
		}
		return ps[i].Name < ps[j].Name
	})
}
