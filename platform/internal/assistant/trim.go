package assistant

import (
	"encoding/json"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
)

// What the model gets per profile: small summaries, never a full page, full-resolution data or samples.
const (
	defaultListItems = 25
	defaultPoints    = 50
	defaultBuckets   = 200
	// contentBudget keeps a trimmed result well inside the turn's tool_result_tokens.
	contentBudget = 24_000
	shortString   = 300
	maxSeries     = 16
	seriesPoints  = 8
)

func (c *Catalogue) profileValue(profile, key string, def int) int {
	if n := c.Profiles[profile][key]; n > 0 {
		return n
	}
	return def
}

// compactor shortens a record: long strings, long arrays and deep nesting become counts and summaries.
type compactor struct {
	depth  int
	arrays int
	str    int
}

func (c compactor) value(v any, depth int) any {
	if isUntrusted(v) {
		return v
	}
	switch x := v.(type) {
	case string:
		if s, cut := cutRunes(x, c.str); cut {
			return s + "…"
		}
		return x
	case map[string]any:
		if depth >= c.depth {
			return map[string]any{"fields": len(x)}
		}
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[k] = c.value(e, depth+1)
		}
		return out
	case []any:
		if len(x) == 0 {
			return x
		}
		if nums, ok := numbers(x); ok && len(x) > 12 {
			return summarise(nums)
		}
		if depth >= c.depth {
			return map[string]any{"count": len(x)}
		}
		n := min(len(x), c.arrays)
		out := make([]any, 0, n+1)
		for _, e := range x[:n] {
			out = append(out, c.value(e, depth+1))
		}
		if len(x) > n {
			out = append(out, map[string]any{"more": len(x) - n})
		}
		return out
	}
	return v
}

// fit compacts v, tighter each time, until its JSON fits the budget.
func fit(v any, budget int) any {
	for _, c := range []compactor{{5, 20, shortString}, {4, 10, 200}, {3, 5, 120}, {2, 3, 80}} {
		out := c.value(v, 0)
		if size(out) <= budget {
			return out
		}
	}
	return compactor{1, 1, 60}.value(v, 0)
}

func size(v any) int {
	b, _ := json.Marshal(v)
	return len(b)
}

func numbers(a []any) ([]*float64, bool) {
	out := make([]*float64, len(a))
	seen := false
	for i, e := range a {
		if e == nil {
			continue
		}
		f, ok := number(e)
		if !ok {
			return nil, false
		}
		out[i] = &f
		seen = true
	}
	return out, seen
}

func summarise(vals []*float64) map[string]any {
	var xs []float64
	for _, v := range vals {
		if v != nil {
			xs = append(xs, *v)
		}
	}
	out := map[string]any{"n": len(vals)}
	if len(xs) == 0 {
		return out
	}
	out["min"], out["max"] = num(slices.Min(xs)), num(slices.Max(xs))
	out["mean"] = num(mean(xs))
	out["first"], out["last"] = num(xs[0]), num(xs[len(xs)-1])
	if len(xs) < len(vals) {
		out["missing"] = len(vals) - len(xs)
	}
	return out
}

func mean(xs []float64) float64 {
	s := 0.0
	for _, x := range xs {
		s += x
	}
	return s / float64(len(xs))
}

// num keeps six significant digits: enough to quote, small enough to read.
func num(f float64) any {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return json.Number(strconv.FormatFloat(f, 'g', 6, 64))
}

// shape turns a redacted result into what the model reads, with citation handles.
func (tt *turnTools) shape(t *Tool, input map[string]any, v any) any {
	whole := ""
	if href, ok := fillCite(t.Cite, input, nil); ok {
		whole = tt.cites.add(resultLabel(t, input), href)
	}
	var out map[string]any
	switch t.Profile {
	case "list":
		out = tt.list(t, v)
	case "event":
		out = shapeEvent(v)
	case "series":
		out = tt.series(v)
	case "envelope":
		out = tt.envelope(v)
	default:
		out = record(v)
	}
	if whole != "" {
		out["cite"] = whole
	}
	return out
}

// record: the whole result, compacted to fit.
func record(v any) map[string]any {
	f := fit(v, contentBudget)
	if m, ok := f.(map[string]any); ok {
		return m
	}
	return map[string]any{"items": f}
}

// list: the first items with their key fields, each with its handle, the total and how to ask for more.
func (tt *turnTools) list(t *Tool, v any) map[string]any {
	items, _ := at(v, t.Items)
	arr, _ := items.([]any)
	limit := tt.tools.Catalogue.profileValue("list", "items", defaultListItems)
	out := map[string]any{"returned": len(arr)}
	total := len(arr)
	if m, ok := v.(map[string]any); ok {
		about := map[string]any{}
		for k, e := range m {
			if "/"+k == t.Items {
				continue
			}
			switch k {
			case "total":
				if n, ok := number(e); ok {
					total = int(n)
				}
			case "next":
				if s, ok := e.(string); ok && s != "" {
					out["next"] = s
				}
			default:
				about[k] = e
			}
		}
		if len(about) > 0 {
			out["about"] = fit(about, contentBudget/4)
		}
	}
	out["total"] = total
	shown := make([]any, 0, min(limit, len(arr)))
	for _, e := range arr[:min(limit, len(arr))] {
		item := listItem(e)
		if m, ok := e.(map[string]any); ok && t.ItemCite != "" {
			if href, ok := fillCite(t.ItemCite, nil, m); ok {
				item.(map[string]any)["cite"] = tt.cites.add(itemLabel(m), href)
			}
		}
		shown = append(shown, item)
	}
	for len(shown) > 5 && size(shown) > contentBudget*3/4 {
		shown = shown[:len(shown)*2/3]
	}
	out["items"] = shown
	out["shown"] = len(shown)
	if total > len(shown) {
		more := "narrow the filters or the window to see others"
		if _, ok := out["next"]; ok {
			more += ", or ask for the next page with the cursor in next"
		}
		out["more"] = more
	}
	return out
}

// listItem keeps an item's key fields: its scalars, nested objects one level deep, and nested lists as counts.
func listItem(v any) any {
	m, ok := v.(map[string]any)
	if !ok {
		return compactor{1, 8, 200}.value(v, 0)
	}
	out := map[string]any{}
	for k, e := range m {
		switch x := e.(type) {
		case nil:
		case string:
			if x == "" || k == "name" && strings.Contains(x, "/") && m["id"] != nil {
				continue
			}
			out[k] = compactor{1, 1, 200}.value(x, 0)
		case []any:
			if _, nums := numbers(x); nums && len(x) <= 8 || allStrings(x) && len(x) <= 8 {
				out[k] = x
			} else if len(x) > 0 {
				out[k] = map[string]any{"count": len(x)}
			}
		case map[string]any:
			if isUntrusted(x) {
				out[k] = x
				continue
			}
			sub := map[string]any{}
			for sk, se := range x {
				switch se.(type) {
				case map[string]any, []any, nil:
				default:
					sub[sk] = compactor{1, 1, 120}.value(se, 0)
				}
			}
			if len(sub) > 0 {
				out[k] = sub
			}
		default:
			out[k] = x
		}
	}
	return out
}

func allStrings(a []any) bool {
	for _, e := range a {
		if _, ok := e.(string); !ok {
			return false
		}
	}
	return true
}

// shapeEvent: the event's key facts, its preferred origin coarsened, its classification and pick summaries.
func shapeEvent(v any) map[string]any {
	e, ok := v.(map[string]any)
	if !ok || e["id"] == nil {
		return record(v)
	}
	out := map[string]any{}
	for _, k := range []string{"id", "volcano", "catalogue", "time", "duration_s", "type", "certainty", "evaluation_mode",
		"evaluation_status", "first_station", "note", "method", "author", "magnitude", "magnitude_type", "energy_j", "deleted_at"} {
		if x, ok := e[k]; ok && x != nil && x != "" {
			out[k] = x
		}
	}
	if o, ok := e["origin"].(map[string]any); ok {
		origin := map[string]any{}
		for _, k := range []string{"time", "latitude", "longitude", "depth_km", "depth_type", "method", "rms_s", "azimuthal_gap_deg",
			"used_station_count", "depth_uncertainty_km", "semi_major_km", "evaluation_status"} {
			if x, ok := o[k]; ok && x != nil {
				origin[k] = x
			}
		}
		out["origin"] = origin
	}
	if c, ok := e["classification"].(map[string]any); ok {
		out["classification"] = compactor{3, 12, 120}.value(c, 0)
	}
	if picks, ok := e["picks"].([]any); ok {
		out["picks"] = pickSummary(picks)
	}
	if amps, ok := e["amplitudes"].([]any); ok {
		out["amplitudes"] = map[string]any{"count": len(amps)}
	}
	if mt, ok := e["moment_tensor"].(map[string]any); ok {
		out["moment_tensor"] = map[string]any{"mw": mt["mw"], "double_couple": mt["double_couple"], "method": mt["method"]}
	}
	return out
}

func pickSummary(picks []any) map[string]any {
	phases := map[string]int{}
	stations := map[string]bool{}
	var probs []float64
	automatic := 0
	for _, p := range picks {
		m, ok := p.(map[string]any)
		if !ok {
			continue
		}
		if ph, ok := m["phase"].(string); ok {
			phases[ph]++
		}
		if sid, ok := m["sid"].(string); ok {
			stations[stationOf(sid)] = true
		}
		if f, ok := number(m["probability"]); ok {
			probs = append(probs, f)
		}
		if mode, _ := m["mode"].(string); mode == "automatic" {
			automatic++
		}
	}
	out := map[string]any{"count": len(picks), "by_phase": phases, "stations": len(stations), "automatic": automatic}
	if len(probs) > 0 {
		out["ml_probability"] = map[string]any{"n": len(probs), "min": num(slices.Min(probs)), "mean": num(mean(probs)),
			"max": num(slices.Max(probs))}
	}
	return out
}

// Series: every numeric series in a result, found on a time axis, summarised with statistics and a few points.

type series struct {
	Name   string
	Times  []time.Time
	Values []*float64
}

type axis struct {
	times []time.Time
	// start and step make an axis of any length.
	start time.Time
	step  time.Duration
}

func (a axis) fits(n int) bool { return a.times == nil && a.step > 0 || len(a.times) == n }

func (a axis) at(n int) []time.Time {
	if a.times != nil {
		return a.times
	}
	out := make([]time.Time, n)
	for i := range out {
		out[i] = a.start.Add(time.Duration(i) * a.step)
	}
	return out
}

var timeFields = []string{"t", "time", "at", "day", "date", "end", "start", "observed_at", "from"}

func parseTime(v any) (time.Time, bool) {
	s, ok := v.(string)
	if !ok {
		return time.Time{}, false
	}
	for _, layout := range []string{time.RFC3339Nano, "2006-01-02T15:04:05", time.DateOnly} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}

func timeArray(a []any) ([]time.Time, bool) {
	if len(a) < 2 {
		return nil, false
	}
	out := make([]time.Time, len(a))
	for i, e := range a {
		t, ok := parseTime(e)
		if !ok {
			return nil, false
		}
		out[i] = t
	}
	return out, true
}

// findSeries walks a result for numeric arrays on a time axis and arrays of timed records. consumed are the top-level
// keys that held series.
func findSeries(v any) (found []series, consumed map[string]bool) {
	consumed = map[string]bool{}
	var walk func(v any, path string, axes []axis, depth int)
	walk = func(v any, path string, axes []axis, depth int) {
		if depth > 4 || len(found) >= maxSeries {
			return
		}
		mark := func() {
			if top, _, _ := strings.Cut(path, "."); top != "" {
				consumed[top] = true
			}
		}
		switch x := v.(type) {
		case []any:
			if s := recordSeries(x, path); len(s) > 0 {
				found = append(found, s...)
				mark()
			}
		case map[string]any:
			keys := make([]string, 0, len(x))
			for k := range x {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			local := axes
			axisKeys := map[string]bool{}
			for _, k := range keys {
				if a, ok := x[k].([]any); ok {
					if ts, ok := timeArray(a); ok {
						local = append([]axis{{times: ts}}, local...)
						axisKeys[k] = true
					}
				}
			}
			start, okStart := parseTime(x["start"])
			if !okStart {
				start, okStart = parseTime(x["from"])
			}
			for _, k := range []string{"step_s", "bin_s"} {
				if s, ok := number(x[k]); ok && okStart && s > 0 {
					local = append(local, axis{start: start, step: time.Duration(s * float64(time.Second))})
				}
			}
			for _, k := range keys {
				if axisKeys[k] {
					continue
				}
				name := joinPath(path, k)
				if a, ok := x[k].([]any); ok {
					if vals, ok := numbers(a); ok && len(a) >= 2 {
						for _, ax := range local {
							if ax.fits(len(a)) {
								found = append(found, series{Name: name, Times: ax.at(len(a)), Values: vals})
								if top, _, _ := strings.Cut(name, "."); top != "" {
									consumed[top] = true
								}
								break
							}
						}
						continue
					}
				}
				walk(x[k], name, local, depth+1)
			}
			if len(axisKeys) > 0 && path == "" {
				for k := range axisKeys {
					consumed[k] = true
				}
			}
		}
	}
	walk(v, "", nil, 0)
	if len(found) > maxSeries {
		found = found[:maxSeries]
	}
	return found, consumed
}

func joinPath(path, k string) string {
	if path == "" {
		return k
	}
	return path + "." + k
}

// recordSeries reads an array of timed records, such as [{t, min, max}] or [{day, mean_t_d}], as one series per
// numeric field.
func recordSeries(a []any, path string) []series {
	if len(a) < 2 {
		return nil
	}
	first, ok := a[0].(map[string]any)
	if !ok {
		return nil
	}
	tf := ""
	for _, k := range timeFields {
		if _, ok := parseTime(first[k]); ok {
			tf = k
			break
		}
	}
	if tf == "" {
		return nil
	}
	fields := map[string]bool{}
	for _, e := range a {
		m, ok := e.(map[string]any)
		if !ok {
			return nil
		}
		for k, x := range m {
			if _, ok := number(x); ok {
				fields[k] = true
			}
			if sub, ok := x.(map[string]any); ok {
				for sk, sx := range sub {
					if _, ok := number(sx); ok {
						fields[k+"."+sk] = true
					}
				}
			}
		}
	}
	names := make([]string, 0, len(fields))
	for k := range fields {
		names = append(names, k)
	}
	sort.Strings(names)
	times := make([]time.Time, len(a))
	for i, e := range a {
		times[i], _ = parseTime(e.(map[string]any)[tf])
	}
	var out []series
	for _, f := range names {
		vals := make([]*float64, len(a))
		for i, e := range a {
			var x any
			if top, sub, nested := strings.Cut(f, "."); nested {
				if m, ok := e.(map[string]any)[top].(map[string]any); ok {
					x = m[sub]
				}
			} else {
				x = e.(map[string]any)[f]
			}
			if n, ok := number(x); ok {
				vals[i] = &n
			}
		}
		out = append(out, series{Name: joinPath(path, f), Times: times, Values: vals})
	}
	return out
}

// stats are the numbers the model may quote about a series.
func (s series) stats() map[string]any {
	type pt struct {
		t time.Time
		v float64
	}
	var pts []pt
	for i, v := range s.Values {
		if v != nil && !math.IsNaN(*v) && !math.IsInf(*v, 0) {
			var t time.Time
			if i < len(s.Times) {
				t = s.Times[i]
			}
			pts = append(pts, pt{t, *v})
		}
	}
	out := map[string]any{"n": len(s.Values), "missing": len(s.Values) - len(pts)}
	if len(s.Times) > 0 {
		out["start"], out["end"] = stamp(s.Times[0]), stamp(s.Times[len(s.Times)-1])
	}
	if len(pts) == 0 {
		return out
	}
	xs := make([]float64, len(pts))
	lo, hi := 0, 0
	for i, p := range pts {
		xs[i] = p.v
		if p.v < pts[lo].v {
			lo = i
		}
		if p.v > pts[hi].v {
			hi = i
		}
	}
	out["min"] = map[string]any{"value": num(pts[lo].v), "at": stamp(pts[lo].t)}
	out["max"] = map[string]any{"value": num(pts[hi].v), "at": stamp(pts[hi].t)}
	out["mean"] = num(mean(xs))
	sorted := slices.Clone(xs)
	slices.Sort(sorted)
	out["median"] = num(quantile(sorted, 0.5))
	out["p95"] = num(quantile(sorted, 0.95))
	out["first"], out["last"] = num(xs[0]), num(xs[len(xs)-1])
	if len(pts) >= 2 {
		// Differences this small are rounding, which varies between processors: not a step, nor a trend.
		noise := 1e-9 * max(math.Abs(pts[lo].v), math.Abs(pts[hi].v))
		step, sAt := 0.0, -1
		for i := 1; i < len(pts); i++ {
			if d := pts[i].v - pts[i-1].v; math.Abs(d) > math.Abs(step)+noise {
				step, sAt = d, i
			}
		}
		if sAt > 0 {
			out["largest_step"] = map[string]any{"change": num(step), "at": stamp(pts[sAt].t)}
		}
		if !pts[0].t.IsZero() {
			if slope, ok := slopePerDay(pts[0].t, func(yield func(time.Time, float64) bool) {
				for _, p := range pts {
					if !yield(p.t, p.v) {
						return
					}
				}
			}); ok {
				if days := pts[len(pts)-1].t.Sub(pts[0].t).Hours() / 24; math.Abs(slope*days) <= noise {
					slope = 0
				}
				out["slope_per_day"] = num(slope)
			}
		}
	}
	return out
}

func stamp(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return t.UTC().Format(time.RFC3339)
}

func quantile(sorted []float64, q float64) float64 {
	if len(sorted) == 1 {
		return sorted[0]
	}
	pos := q * float64(len(sorted)-1)
	i := int(pos)
	if i >= len(sorted)-1 {
		return sorted[len(sorted)-1]
	}
	return sorted[i] + (pos-float64(i))*(sorted[i+1]-sorted[i])
}

// slopePerDay is the least-squares trend, per day.
func slopePerDay(t0 time.Time, pts func(func(time.Time, float64) bool)) (float64, bool) {
	var n, sx, sy, sxx, sxy float64
	for t, v := range pts {
		x := t.Sub(t0).Hours() / 24
		n++
		sx += x
		sy += v
		sxx += x * x
		sxy += x * v
	}
	d := n*sxx - sx*sx
	if n < 2 || d == 0 {
		return 0, false
	}
	return (n*sxy - sx*sy) / d, true
}

// resample gives at most n points, each the mean of its bucket, at the bucket's first time.
func (s series) resample(n int) [][2]any {
	var out [][2]any
	size := max(1, int(math.Ceil(float64(len(s.Values))/float64(n))))
	for i := 0; i < len(s.Values); i += size {
		end := min(i+size, len(s.Values))
		var xs []float64
		for _, v := range s.Values[i:end] {
			if v != nil {
				xs = append(xs, *v)
			}
		}
		var t any
		if i < len(s.Times) {
			t = stamp(s.Times[i])
		}
		if len(xs) == 0 {
			out = append(out, [2]any{t, nil})
		} else {
			out = append(out, [2]any{t, num(mean(xs))})
		}
	}
	return out
}

// series: per series its statistics, and for the first few up to the profile's points; other fields compacted.
func (tt *turnTools) series(v any) map[string]any {
	found, consumed := findSeries(v)
	points := tt.tools.Catalogue.profileValue("series", "points", defaultPoints)
	out := map[string]any{}
	var list []any
	for i, s := range found {
		e := map[string]any{"name": s.Name, "stats": s.stats()}
		if i < seriesPoints {
			e["points"] = s.resample(points)
			if len(s.Values) > points {
				e["points_are"] = "bucket means"
			}
		}
		list = append(list, e)
	}
	out["series"] = list
	if m, ok := v.(map[string]any); ok {
		rest := map[string]any{}
		for k, e := range m {
			if !consumed[k] {
				rest[k] = e
			}
		}
		if len(rest) > 0 {
			out["about"] = fit(rest, contentBudget/3)
		}
	}
	if len(found) == 0 {
		out["other"] = fit(v, contentBudget)
	}
	return out
}

// envelope: the peak per bucket, regrouped to the profile's buckets, the peak, and the time above the noise.
func (tt *turnTools) envelope(v any) map[string]any {
	e, ok := v.(map[string]any)
	if !ok {
		return map[string]any{"empty": true, "note": "no data in this window"}
	}
	lo, _ := e["min"].([]any)
	hi, _ := e["max"].([]any)
	bucketMS, _ := number(e["bucket_ms"])
	start, _ := parseTime(e["start"])
	n := min(len(lo), len(hi))
	peaks := make([]*float64, n)
	for i := range n {
		a, okA := number(lo[i])
		b, okB := number(hi[i])
		if okA && okB {
			p := max(math.Abs(a), math.Abs(b))
			peaks[i] = &p
		}
	}
	limit := tt.tools.Catalogue.profileValue("envelope", "buckets", defaultBuckets)
	group := max(1, int(math.Ceil(float64(n)/float64(limit))))
	var grouped []any
	for i := 0; i < n; i += group {
		var m *float64
		for _, p := range peaks[i:min(i+group, n)] {
			if p != nil && (m == nil || *p > *m) {
				m = p
			}
		}
		if m == nil {
			grouped = append(grouped, nil)
		} else {
			grouped = append(grouped, num(*m))
		}
	}
	out := map[string]any{"start": stamp(start), "buckets": n, "bucket_ms": bucketMS, "peak_per_bucket": grouped,
		"peak_bucket_ms": bucketMS * float64(group)}
	if sid, ok := e["sid"].(string); ok {
		out["sid"] = sid
	}
	var xs []float64
	peak := -1
	empty := 0
	for i, p := range peaks {
		if p == nil {
			empty++
			continue
		}
		xs = append(xs, *p)
		if peak < 0 || *p > *peaks[peak] {
			peak = i
		}
	}
	out["empty_buckets"] = empty
	if peak < 0 {
		return out
	}
	bucket := time.Duration(bucketMS * float64(time.Millisecond))
	out["peak"] = map[string]any{"value": num(*peaks[peak]), "at": stamp(start.Add(time.Duration(peak) * bucket))}
	sorted := slices.Clone(xs)
	slices.Sort(sorted)
	noise := quantile(sorted, 0.5)
	threshold := 3 * noise
	above, first, last := 0, -1, -1
	for i, p := range peaks {
		if p != nil && *p > threshold {
			above++
			if first < 0 {
				first = i
			}
			last = i
		}
	}
	a := map[string]any{"noise": num(noise), "threshold": num(threshold), "seconds": num(float64(above) * bucketMS / 1000)}
	if first >= 0 {
		a["first"], a["last"] = stamp(start.Add(time.Duration(first)*bucket)), stamp(start.Add(time.Duration(last+1)*bucket))
	}
	out["above_noise"] = a
	out["noise_is"] = "median bucket peak; above means over three times it"
	return out
}
