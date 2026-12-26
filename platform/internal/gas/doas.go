package gas

import (
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"time"
)

// window is the [from, to) asked for, at most maxDays long, by default the last defHours; to is never after now.
func (c *call) window(defHours, maxDays int) (time.Time, time.Time) {
	to := c.now
	parse := func(v string) time.Time {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			bad("from and to must be RFC 3339 times, from before to")
		}
		return t.UTC()
	}
	if v := c.query("to"); v != "" {
		to = parse(v)
	}
	from := to.Add(-time.Duration(defHours) * time.Hour)
	if v := c.query("from"); v != "" {
		from = parse(v)
	}
	if !from.Before(to) {
		bad("from and to must be RFC 3339 times, from before to")
	}
	if to.Sub(from) > time.Duration(maxDays)*24*time.Hour {
		bad("the window may be at most %d days", maxDays)
	}
	if to.After(c.now) {
		to = c.now.Add(time.Second)
	}
	return from, to
}

func (c *call) intQuery(name string, def, lo, hi int) int {
	v := c.query(name)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < lo || n > hi {
		bad("%s must be a whole number from %d to %d", name, lo, hi)
	}
	return n
}

func scanID(instrument string, at time.Time) string {
	return fmt.Sprintf("sc-%s-%d", instrument, at.Unix())
}

func getScan(t tx, id string) Scan {
	var x Scan
	if !t.get(kScans, id, &x) {
		notFound("scan", id)
	}
	return x
}

// ScanInput is a scan as an instrument or an import gives it: a column profile the service integrates, or a flux
// computed elsewhere.
type ScanInput struct {
	StartedAt                     time.Time
	DurationS                     int
	HeightM, SpeedMS, DirDeg      float64
	SpeedSource                   string
	Angles, Columns, ColumnErr    []float64
	FluxKgS, FluxErrKgS, Complete *float64
	Quality                       string
	Origin                        string
}

// buildScan turns an input into the scan record (and its profile, when given) for an instrument.
func buildScan(in Instrument, x ScanInput, now time.Time) (Scan, *Profile) {
	sc := Scan{ID: scanID(in.ID, x.StartedAt), InstrumentID: in.ID, VolcanoID: in.VolcanoID, StartedAt: x.StartedAt, DurationS: x.DurationS,
		PlumeHeightM: x.HeightM, PlumeSpeedMS: x.SpeedMS, PlumeDirectionDeg: x.DirDeg, SpeedSource: x.SpeedSource, Origin: x.Origin, CreatedAt: now}
	sc.Name = nameOf("gas_scan", sc.ID)
	var prof *Profile
	if len(x.Columns) > 0 {
		r := scanFlux(*in.Scan, x.Angles, x.Columns, x.ColumnErr, x.HeightM, x.SpeedMS, x.DirDeg, x.SpeedSource)
		sc.FluxKgS = round(r.kgS, 3)
		sc.FluxTD = round(kgsToTD(r.kgS), 1)
		sc.FluxErrTD = round(sc.FluxTD*r.errRel, 1)
		sc.PeakColumn, sc.Completeness, sc.AutoQuality = ptr(round(r.peak, 1)), round(r.completeness, 2), r.quality
		if r.peak > 0 {
			sc.PlumeCentreDeg, sc.PlumeWidthDeg = ptr(round(r.centre, 1)), ptr(round(r.width, 1))
		}
		sc.HasProfile = true
		prof = &Profile{ID: sc.ID, Angles: x.Angles, Columns: x.Columns, ColumnErr: x.ColumnErr}
	} else {
		sc.FluxKgS = round(*x.FluxKgS, 3)
		sc.FluxTD = round(kgsToTD(*x.FluxKgS), 1)
		if x.FluxErrKgS != nil {
			sc.FluxErrTD = round(kgsToTD(*x.FluxErrKgS), 1)
		} else {
			sp, ok := speedSources[x.SpeedSource]
			if !ok {
				sp = 0.4
			}
			sc.FluxErrTD = round(sc.FluxTD*math.Hypot(sp, heightErrRel), 1)
		}
		sc.Completeness = 1
		if x.Complete != nil {
			sc.Completeness = *x.Complete
		}
		sc.AutoQuality = "good"
		if sc.Completeness < 0.9 {
			sc.AutoQuality = "fair"
		}
		if sc.Completeness < 0.7 {
			sc.AutoQuality = "poor"
		}
	}
	if x.Quality != "" {
		sc.AutoQuality = x.Quality
	}
	sc.Quality = sc.AutoQuality
	return sc, prof
}

// putScan writes a scan, keeping the review of a scan it replaces.
func putScan(t tx, sc Scan, prof *Profile) Scan {
	var prev Scan
	if t.get(kScans, sc.ID, &prev) && prev.Review != nil {
		sc.Review = prev.Review
		sc.Quality = prev.Review.Quality
	}
	t.put(kScans, sc.ID, &sc)
	if prof != nil {
		t.put(kProfiles, sc.ID, prof)
	} else if prev.HasProfile {
		t.del(kProfiles, sc.ID)
	}
	return sc
}

func (c *call) scanInput(b obj, in Instrument) ScanInput {
	x := ScanInput{StartedAt: *c.time(b, "started_at", true), Origin: "instrument"}
	if c.token.Principal != "" && !isService(c.token.Principal) {
		x.Origin = "manual"
	}
	x.DurationS = int(deref(b.number("duration_s", 0, 3600, false)))
	x.HeightM = *b.number("plume_height_m", 10, 20000, true)
	x.SpeedMS = *b.number("plume_speed_ms", 0.1, 60, true)
	x.DirDeg = *b.number("plume_direction_deg", 0, 360, true)
	x.SpeedSource = *b.oneOf("speed_source", speedSourceNames(), true)
	if q := b.oneOf("quality", qualities, false); q != nil {
		x.Quality = *q
	}
	x.Angles, x.Columns, x.ColumnErr = b.floats("angles", -90, 90), b.floats("columns", -1e5, 1e6), b.floats("column_err", 0, 1e6)
	if len(x.Columns) > 0 {
		if len(x.Angles) != len(x.Columns) || (len(x.ColumnErr) > 0 && len(x.ColumnErr) != len(x.Columns)) {
			bad("angles, columns and column_err must have the same length")
		}
		if len(x.Columns) < 5 {
			bad("a profile needs at least 5 angles")
		}
		if in.Scan == nil {
			bad("the instrument has no scan geometry")
		}
	} else {
		x.FluxKgS = b.number("flux_kg_s", 0, 1e4, false)
		if x.FluxKgS == nil {
			bad("give either columns (with angles) or flux_kg_s")
		}
		x.FluxErrKgS = b.number("flux_err_kg_s", 0, 1e4, false)
		x.Complete = b.number("completeness", 0, 1, false)
	}
	return x
}

func isService(p string) bool { return len(p) > 8 && p[:8] == "service:" }

// floats reads a list of numbers in [lo, hi], at most 2000.
func (b obj) floats(key string, lo, hi float64) []float64 {
	v, ok := b[key]
	if !ok || v == nil {
		return nil
	}
	arr, ok := v.([]any)
	if !ok || len(arr) > 2000 {
		bad("%s must be a list of at most 2000 numbers", key)
	}
	out := make([]float64, len(arr))
	for i, x := range arr {
		f, ok := x.(float64)
		if !ok || f < lo || f > hi {
			bad("%s must be numbers between %s and %s", key, fnum(lo), fnum(hi))
		}
		out[i] = f
	}
	return out
}

type DailyFlux struct {
	Day        string   `json:"day"`
	MeanTD     *float64 `json:"mean_t_d"`
	ErrTD      *float64 `json:"err_t_d"`
	MinTD      *float64 `json:"min_t_d"`
	MaxTD      *float64 `json:"max_t_d"`
	Scans      int      `json:"scans"`
	Used       int      `json:"used"`
	TraverseTD *float64 `json:"traverse_t_d"`
}

// dailyFlux: per UTC day, the mean flux of the scans of good or fair quality, its standard error together with
// the scans' own uncertainty, the range, and the mean of the day's traverses.
func dailyFlux(t tx, volcano string, start time.Time, days int) []DailyFlux {
	end := start.Add(time.Duration(days) * 24 * time.Hour)
	var scans []Scan
	t.list(kScans, eq("volcano_id", volcano).between(start, end), &scans)
	var travs []Traverse
	t.list(kTraverses, eq("volcano_id", volcano).between(start, end), &travs)
	out := make([]DailyFlux, days)
	vals := make([][]float64, days)
	errs := make([][]float64, days)
	tv := make([][]float64, days)
	for i := range out {
		out[i].Day = start.Add(time.Duration(i) * 24 * time.Hour).Format("2006-01-02")
	}
	for _, s := range scans {
		i := int(s.StartedAt.Sub(start) / (24 * time.Hour))
		if i < 0 || i >= days {
			continue
		}
		out[i].Scans++
		if s.Quality == "poor" {
			continue
		}
		vals[i] = append(vals[i], s.FluxTD)
		errs[i] = append(errs[i], s.FluxErrTD)
	}
	for _, x := range travs {
		if i := int(x.StartedAt.Sub(start) / (24 * time.Hour)); i >= 0 && i < days {
			tv[i] = append(tv[i], x.FluxTD)
		}
	}
	for i := range out {
		if n := len(vals[i]); n > 0 {
			mean, sd := meanSD(vals[i])
			e, _ := meanSD(errs[i])
			out[i].Used = n
			out[i].MeanTD = ptr(round(mean, 1))
			out[i].ErrTD = ptr(round(math.Sqrt(sd*sd/float64(n)+e*e/float64(n)), 1))
			out[i].MinTD, out[i].MaxTD = ptr(slices.Min(vals[i])), ptr(slices.Max(vals[i]))
		}
		if len(tv[i]) > 0 {
			m, _ := meanSD(tv[i])
			out[i].TraverseTD = ptr(round(m, 1))
		}
	}
	return out
}

func meanSD(v []float64) (float64, float64) {
	var s, ss float64
	for _, x := range v {
		s += x
	}
	m := s / float64(len(v))
	for _, x := range v {
		ss += (x - m) * (x - m)
	}
	if len(v) < 2 {
		return m, 0
	}
	return m, math.Sqrt(ss / float64(len(v)-1))
}

func dayStart(t time.Time) time.Time { return t.UTC().Truncate(24 * time.Hour) }

func (s *Service) doasRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/scans", pRead, func(c *call) {
		from, to := c.window(24, 31)
		limit := c.intQuery("limit", 2000, 1, 5000)
		q := c.query("quality")
		if q != "" && !slices.Contains(qualities, q) {
			bad("quality must be one of good, fair, poor")
		}
		out := []Scan{}
		c.read(func(t tx) {
			t.list(kScans, eq("volcano_id", c.query("volcano"), "instrument_id", c.query("instrument")).between(from, to).top(limit), &out)
		})
		if q != "" {
			out = slices.DeleteFunc(out, func(x Scan) bool { return x.Quality != q })
		}
		c.reply(200, map[string]any{"scans": out, "from": from, "to": to})
	})
	s.handle(mux, "GET /v1/scans/{id}", pRead, func(c *call) {
		var sc Scan
		var prof *Profile
		var in Instrument
		c.read(func(t tx) {
			sc = getScan(t, c.path("id"))
			var p Profile
			if t.get(kProfiles, sc.ID, &p) {
				prof = &p
			}
			t.get(kInstruments, sc.InstrumentID, &in)
		})
		c.reply(200, map[string]any{"scan": sc, "profile": prof, "geometry": in.Scan})
	})
	s.handle(mux, "POST /v1/scans", pWrite, func(c *call) {
		b := c.body(false)
		var sc Scan
		c.write(func(t tx) {
			in := getInstrument(t, *b.text("instrument_id", 63, true))
			if in.Kind != "scanning_doas" {
				bad("the instrument is not a scanning DOAS")
			}
			if !in.Active {
				conflict("the instrument is not active")
			}
			x, prof := buildScan(in, c.scanInput(b, in), c.now)
			sc = putScan(t, x, prof)
		})
		c.audit("scan recorded", sc.Name, "flux_t_d", sc.FluxTD)
		c.reply(201, sc)
	})
	s.handle(mux, "PUT /v1/scans/{id}/review", pReview, func(c *call) {
		b := c.body(false)
		rv := Review{Quality: *b.oneOf("quality", qualities, true), Note: deref(b.text("note", 500, false)), By: c.actor, At: c.now}
		var sc Scan
		c.write(func(t tx) {
			sc = getScan(t, c.path("id"))
			sc.Review, sc.Quality = &rv, rv.Quality
			t.put(kScans, sc.ID, &sc)
		})
		c.audit("scan reviewed", sc.Name, "quality", rv.Quality)
		c.reply(200, sc)
	})
	s.handle(mux, "GET /v1/flux/daily", pRead, func(c *call) {
		v := c.query("volcano")
		if v == "" {
			bad("volcano is required")
		}
		days := c.intQuery("days", 30, 1, 366)
		_, to := c.window(24, 366)
		start := dayStart(to).Add(-time.Duration(days-1) * 24 * time.Hour)
		var out []DailyFlux
		c.read(func(t tx) { out = dailyFlux(t, v, start, days) })
		c.reply(200, map[string]any{"volcano_id": v, "days": out})
	})

	s.handle(mux, "GET /v1/traverses", pRead, func(c *call) {
		from, to := c.window(90*24, 366)
		out := []Traverse{}
		c.read(func(t tx) { t.list(kTraverses, eq("volcano_id", c.query("volcano")).between(from, to), &out) })
		for i := range out {
			out[i].Points = nil
		}
		c.reply(200, map[string]any{"traverses": out})
	})
	s.handle(mux, "GET /v1/traverses/{id}", pRead, func(c *call) {
		var x Traverse
		c.read(func(t tx) {
			if !t.get(kTraverses, c.path("id"), &x) {
				notFound("traverse", c.path("id"))
			}
		})
		c.reply(200, x)
	})
	s.handle(mux, "POST /v1/traverses", pImport, func(c *call) {
		b := c.body(false)
		var x Traverse
		c.write(func(t tx) {
			x = c.traverseInput(t, b)
			t.put(kTraverses, x.ID, &x)
		})
		c.audit("traverse recorded", x.Name, "flux_t_d", x.FluxTD)
		c.reply(201, x)
	})
	s.handle(mux, "DELETE /v1/traverses/{id}", pImport, func(c *call) {
		id := c.path("id")
		c.write(func(t tx) {
			var x Traverse
			if !t.get(kTraverses, id, &x) {
				notFound("traverse", id)
			}
			t.del(kTraverses, id)
		})
		c.audit("traverse deleted", nameOf("gas_traverse", id))
		c.reply(204, nil)
	})
}

func (c *call) traverseInput(t tx, b obj) Traverse {
	x := Traverse{ID: newID("tr"), Origin: "manual", CreatedBy: c.actor, CreatedAt: c.now}
	x.VolcanoID = b.volcano(true, "")
	if id := b.text("instrument_id", 63, false); id != nil && *id != "" {
		in := getInstrument(t, *id)
		if in.Kind != "mobile_doas" {
			bad("the instrument is not a mobile DOAS")
		}
		x.InstrumentID = id
	}
	x.StartedAt = *c.time(b, "started_at", true)
	x.EndedAt = *c.time(b, "ended_at", true)
	if !x.EndedAt.After(x.StartedAt) {
		bad("ended_at must be after started_at")
	}
	x.PlumeSpeedMS = *b.number("plume_speed_ms", 0.1, 60, true)
	x.PlumeDirectionDeg = *b.number("plume_direction_deg", 0, 360, true)
	x.SpeedSource = *b.oneOf("speed_source", speedSourceNames(), true)
	arr, ok := b["points"].([]any)
	if !ok || len(arr) < 5 || len(arr) > 5000 {
		bad("points must be a list of 5 to 5000 positions with their columns")
	}
	for _, p := range arr {
		o := asObj(p, "a point")
		x.Points = append(x.Points, TraversePoint{Lon: *o.number("lon", -180, 180, true), Lat: *o.number("lat", -90, 90, true), Column: *o.number("column_ppmm", -1e4, 1e5, true)})
	}
	x.FluxTD, x.FluxErrTD, x.LengthKm = traverseFlux(x.Points, x.PlumeSpeedMS, x.PlumeDirectionDeg, x.SpeedSource)
	if v := b.text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	x.Name = nameOf("gas_traverse", x.ID)
	return x
}
