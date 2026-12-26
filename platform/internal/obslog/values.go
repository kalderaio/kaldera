package obslog

import (
	"context"
	"fmt"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type EventType struct {
	Code   string `json:"code"`
	NameEN string `json:"name_en"`
	NameID string `json:"name_id"`
}

type EDMLine struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type Gauge struct {
	ID          string   `json:"id"`
	DisplayName string   `json:"display_name"`
	RiverIDs    []string `json:"river_ids"`
	Active      bool     `json:"active"`
}

// extras is what a document shows beyond the snapshot every report has.
type extras struct {
	types    []EventType
	previous map[string]int
	trend    *Trend
	lines    []LineSeries
	rain     *peakRain
}

// peakRain is the wettest hour of the period: where, when, and how long the rain around it lasted.
type peakRain struct {
	mm      float64
	gauge   string
	at      time.Time
	minutes int
}

func readExtras(ctx context.Context, src Sources, volcano string, p period, loc *time.Location, l *Layout) extras {
	var x extras
	days, lineDays := 0, 0
	wanted := map[string]bool{}
	for _, b := range l.Blocks {
		if b.Type == "chart" && b.Show == "quakes" {
			days = max(days, b.Days)
		}
		if b.Show == "lines" {
			lineDays = max(lineDays, b.Days)
			for _, id := range b.Lines {
				wanted[id] = true
			}
		}
		for _, m := range codePattern.FindAllStringSubmatch(b.Text, -1) {
			if rest, ok := strings.CutPrefix(m[1], "line."); ok {
				if i := strings.LastIndex(rest, "."); i > 0 {
					wanted[rest[:i]] = true
				}
			}
		}
	}
	var wg sync.WaitGroup
	run := func(fn func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fn()
		}()
	}
	run(func() { x.types, _ = src.EventTypes(ctx) })
	run(func() {
		before := period{p.start.Add(p.start.Sub(p.end)), p.start, p.bin}
		if p.start.In(loc).Day() == 1 && p.end.In(loc).Day() == 1 && p.end.Sub(p.start) > 27*24*time.Hour {
			before.start = p.start.In(loc).AddDate(0, -1, 0)
		}
		if s, err := src.Seismicity(ctx, volcano, before.start, before.end, before.bin); err == nil && s != nil {
			x.previous = map[string]int{}
			for typ, row := range s.Counts {
				for _, n := range row {
					x.previous[typ] += int(n)
				}
			}
		}
	})
	if days > 0 {
		run(func() { x.trend = readTrend(ctx, src, volcano, p, loc, days) })
	}
	run(func() {
		from := p.start
		if s := p.end.AddDate(0, 0, -lineDays); lineDays > 0 && s.Before(from) {
			from = s
		}
		x.lines = readLines(ctx, src, volcano, wanted, from, p.end)
	})
	run(func() { x.rain = readRain(ctx, src, volcano, p) })
	wg.Wait()
	return x
}

func readTrend(ctx context.Context, src Sources, volcano string, p period, loc *time.Location, days int) *Trend {
	end := p.end.In(loc)
	span := period{end.AddDate(0, 0, -days), end, "day"}
	s, err := src.Seismicity(ctx, volcano, span.start, span.end, "day")
	if err != nil || s == nil {
		return nil
	}
	bins := span.bins(loc)
	out := &Trend{Days: make([]time.Time, len(bins)), Counts: map[string][]float64{}}
	for i, b := range bins {
		out.Days[i] = b.UTC()
	}
	for _, typ := range s.Types {
		row := make([]float64, len(bins))
		for k, at := range s.Bins {
			if i := index(bins, span.end, at); i >= 0 && k < len(s.Counts[typ]) {
				row[i] += s.Counts[typ][k]
			}
		}
		out.Counts[typ] = row
	}
	return out
}

// readLines lists every line of the volcano and reads the series of the wanted ones.
func readLines(ctx context.Context, src Sources, volcano string, wanted map[string]bool, from, to time.Time) []LineSeries {
	out := []LineSeries{}
	if edm, err := src.EDMLines(ctx, volcano, from, to); err == nil {
		for _, l := range edm {
			out = append(out, LineSeries{ID: l.ID, Title: l.Title, Kind: "edm", T: []time.Time{}, Metres: []float64{}})
		}
	}
	if gnss, err := src.Baselines(ctx, volcano, from, to); err == nil {
		for _, b := range gnss {
			out = append(out, LineSeries{ID: b.ID, Title: b.A + " – " + b.B, Kind: "gnss", T: []time.Time{}, Metres: []float64{}})
		}
	}
	for i := range out {
		if !wanted[out[i].ID] {
			continue
		}
		var err error
		var s *LineSeries
		if out[i].Kind == "edm" {
			s, err = src.EDMSeries(ctx, volcano, out[i].ID, from, to)
		} else {
			s, err = src.BaselineSeries(ctx, volcano, out[i].ID, from, to)
		}
		if err == nil && s != nil {
			out[i].T, out[i].Metres = s.T, s.Metres
		}
	}
	return out
}

const rainStep = 10 * time.Minute

func readRain(ctx context.Context, src Sources, volcano string, p period) *peakRain {
	rivers, err := src.Rivers(ctx)
	if err != nil {
		return nil
	}
	mine := map[string]bool{}
	for _, r := range rivers {
		if r.VolcanoID == volcano {
			mine[r.ID] = true
		}
	}
	gauges, err := src.Gauges(ctx)
	if err != nil {
		return nil
	}
	var best *peakRain
	for _, g := range gauges {
		if !g.Active || !slices.ContainsFunc(g.RiverIDs, func(id string) bool { return mine[id] }) {
			continue
		}
		s, err := src.GaugeRain(ctx, g.ID, p.start, p.end)
		if err != nil || s == nil {
			continue
		}
		if r := wettestHour(s); r != nil && (best == nil || r.mm > best.mm) {
			r.gauge = g.DisplayName
			best = r
		}
	}
	return best
}

// wettestHour finds the most rain in any 60 minutes, and the length of the rain around it; a dry half hour ends it.
func wettestHour(s *RainSeries) *peakRain {
	step := time.Duration(s.StepS) * time.Second
	if step <= 0 {
		return nil
	}
	n := max(1, int(time.Hour/step))
	reported := false
	at := func(i int) float64 {
		if i < 0 || i >= len(s.Values) || s.Values[i] == nil {
			return 0
		}
		return *s.Values[i]
	}
	best, from := 0.0, 0
	sum := 0.0
	for i, v := range s.Values {
		reported = reported || v != nil
		sum += at(i) - at(i-n)
		if sum > best+1e-9 {
			best, from = sum, max(0, i-n+1)
		}
	}
	if !reported {
		return nil
	}
	out := &peakRain{mm: best, at: s.From.Add(time.Duration(from) * step)}
	if best == 0 {
		return out
	}
	dry := max(1, int(30*time.Minute/step))
	first, last := from, from
	for last < len(s.Values) && at(last) == 0 {
		last++
	}
	first = last
	for i, gap := first-1, 0; i >= 0 && gap < dry; i-- {
		if at(i) > 0 {
			first, gap = i, 0
		} else {
			gap++
		}
	}
	for i, gap := last+1, 0; i < len(s.Values) && gap < dry; i++ {
		if at(i) > 0 {
			last, gap = i, 0
		} else {
			gap++
		}
	}
	out.at = s.From.Add(time.Duration(first) * step)
	out.minutes = int((time.Duration(last-first+1) * step) / time.Minute)
	return out
}

var months = map[string][]string{
	"en": {"January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"},
	"id": {"Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"},
}

var words = map[string]map[string]string{
	"en": {"and": "and", "toward": "toward", "upto": "up to", "higher": "higher than", "lower": "lower than", "same": "the same as", "none": "none",
		"N": "the north", "NE": "the north-east", "E": "the east", "SE": "the south-east", "S": "the south", "SW": "the south-west", "W": "the west", "NW": "the north-west",
		"white": "white", "grey": "grey", "dark_grey": "dark grey", "black": "black", "thin": "thin", "moderate": "moderate", "thick": "thick"},
	"id": {"and": "dan", "toward": "ke arah", "upto": "sejauh maksimum", "higher": "lebih tinggi daripada", "lower": "lebih rendah daripada", "same": "sama dengan", "none": "tidak ada",
		"N": "utara", "NE": "timur laut", "E": "timur", "SE": "tenggara", "S": "selatan", "SW": "barat daya", "W": "barat", "NW": "barat laut",
		"white": "putih", "grey": "kelabu", "dark_grey": "kelabu tua", "black": "hitam", "thin": "tipis", "moderate": "sedang", "thick": "tebal"},
}

func numberText(v float64, digits int, lang string) string {
	s := strconv.FormatFloat(math.Abs(v), 'f', digits, 64)
	whole, frac, _ := strings.Cut(s, ".")
	group, point := ",", "."
	if lang == "id" {
		group, point = ".", ","
	}
	for i := len(whole) - 3; i > 0; i -= 3 {
		whole = whole[:i] + group + whole[i:]
	}
	if frac != "" {
		whole += point + frac
	}
	if v < 0 && strings.Trim(s, "0.") != "" {
		whole = "−" + whole
	}
	return whole
}

func dateText(t time.Time, lang string) string {
	return fmt.Sprintf("%d %s %d", t.Day(), months[lang][t.Month()-1], t.Year())
}

// rangeText is a span of whole days, saying the month and year once when both ends share them.
func rangeText(a, b time.Time, lang string) string {
	m := months[lang]
	switch {
	case a.Year() != b.Year():
		return dateText(a, lang) + " – " + dateText(b, lang)
	case a.Month() != b.Month():
		return fmt.Sprintf("%d %s – %s", a.Day(), m[a.Month()-1], dateText(b, lang))
	case a.Day() != b.Day():
		return fmt.Sprintf("%d – %s", a.Day(), dateText(b, lang))
	}
	return dateText(a, lang)
}

func listText(items []string, lang string) string {
	switch n := len(items); n {
	case 0:
		return words[lang]["none"]
	case 1:
		return items[0]
	case 2:
		return items[0] + " " + words[lang]["and"] + " " + items[1]
	default:
		return strings.Join(items[:n-1], ", ") + ", " + words[lang]["and"] + " " + items[n-1]
	}
}

// reportValues are the values a report's text can name, as written in the document's language. What was not measured
// has no value, so a report cannot say zero when nobody looked.
func reportValues(r *Report, p period, loc *time.Location, x extras, now time.Time) map[string]string {
	lang := r.Document.Language
	s := r.Data
	last := p.end.In(loc).Add(-time.Second)
	v := map[string]string{
		"volcano": r.VolcanoName, "period": rangeText(p.start.In(loc), last, lang), "period_start": dateText(p.start.In(loc), lang),
		"period_end": dateText(last, lang), "report_date": dateText(now.In(loc), lang),
	}
	if s.Level.AtEnd != nil {
		v["level"] = strings.ToUpper(*s.Level.AtEnd)
	}
	if s.Seismicity.Status == "ok" {
		quakeValues(v, s.Seismicity, x, lang)
	}
	if o := s.Observations; o.Entries > 0 {
		observationValues(v, o, lang)
	}
	if x.rain != nil {
		v["rain.max"] = numberText(x.rain.mm, 1, lang)
		if x.rain.mm > 0 {
			v["rain.gauge"], v["rain.day"] = x.rain.gauge, dateText(x.rain.at.In(loc), lang)
			v["rain.minutes"] = numberText(float64(x.rain.minutes), 0, lang)
		}
	}
	if s.Lahar.Status == "ok" {
		v["lahar.count"] = numberText(float64(len(s.Lahar.Lahars)), 0, lang)
		v["lahar.detections"] = numberText(float64(len(s.Lahar.FlowEvents)), 0, lang)
	}
	for _, l := range x.lines {
		var in []float64
		for i, at := range l.T {
			if !at.Before(p.start) && at.Before(p.end) {
				in = append(in, l.Metres[i])
			}
		}
		if len(in) == 0 {
			continue
		}
		v["line."+l.ID+".min"], v["line."+l.ID+".max"] = numberText(slices.Min(in), 3, lang), numberText(slices.Max(in), 3, lang)
		if len(in) > 1 {
			v["line."+l.ID+".change"] = numberText((in[len(in)-1]-in[0])*1000, 0, lang)
		}
	}
	return v
}

func typeNames(types []EventType, lang string) map[string]string {
	out := map[string]string{}
	for _, t := range types {
		out[t.Code] = t.NameEN
		if lang == "id" {
			out[t.Code] = t.NameID
		}
	}
	return out
}

func quakeValues(v map[string]string, q SeismicitySection, x extras, lang string) {
	w := words[lang]
	names := typeNames(x.types, lang)
	order := map[string]int{}
	for i, t := range x.types {
		order[t.Code] = i + 1
	}
	types := slices.Clone(q.Types)
	sort.SliceStable(types, func(i, j int) bool { return order[types[i]] < order[types[j]] })
	v["quakes.total"] = numberText(float64(q.Events), 0, lang)
	var parts []string
	for _, t := range types {
		n := numberText(float64(q.Totals[t]), 0, lang)
		v["quakes."+t] = n
		if q.Totals[t] == 0 {
			continue
		}
		if names[t] != "" {
			parts = append(parts, fmt.Sprintf("%s %s (%s)", n, names[t], t))
		} else {
			parts = append(parts, n+" "+t)
		}
	}
	for _, t := range x.types {
		if _, ok := v["quakes."+t.Code]; !ok {
			v["quakes."+t.Code] = "0"
		}
	}
	v["quakes.list"] = listText(parts, lang)
	if x.previous != nil {
		before := 0
		for _, n := range x.previous {
			before += n
		}
		v["quakes.previous"] = numberText(float64(before), 0, lang)
		switch {
		case q.Events > before:
			v["quakes.compare"] = w["higher"]
		case q.Events < before:
			v["quakes.compare"] = w["lower"]
		default:
			v["quakes.compare"] = w["same"]
		}
	}
}

// PlaceTotal is what went toward one river or direction over the period.
type PlaceTotal struct {
	Kind      string   `json:"kind"`
	Place     string   `json:"place"`
	Direction string   `json:"direction"`
	Count     int      `json:"count"`
	MaxRunout *float64 `json:"max_runout_m"`
}

// placeTotals groups the runs seen by the place they went to, or by direction when no place was written.
func placeTotals(entries []*Entry) []PlaceTotal {
	out := []PlaceTotal{}
	for _, e := range entries {
		for _, a := range e.Activity {
			place := strings.TrimSpace(a.Place)
			i := slices.IndexFunc(out, func(p PlaceTotal) bool {
				return p.Kind == a.Kind && strings.EqualFold(p.Place, place) && (place != "" || p.Direction == a.Direction)
			})
			if i < 0 {
				out = append(out, PlaceTotal{Kind: a.Kind, Place: place, Direction: a.Direction})
				i = len(out) - 1
			}
			out[i].Count += a.Count
			if a.RunoutM != nil && (out[i].MaxRunout == nil || *a.RunoutM > *out[i].MaxRunout) {
				m := *a.RunoutM
				out[i].MaxRunout = &m
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Kind != out[j].Kind {
			return slices.Index(activityKinds, out[i].Kind) > slices.Index(activityKinds, out[j].Kind)
		}
		return out[i].Count > out[j].Count
	})
	return out
}

func observationValues(v map[string]string, o ObservationsSection, lang string) {
	w := words[lang]
	if o.PlumeMinM != nil {
		v["plume.min"] = numberText(*o.PlumeMinM, 0, lang)
	}
	var top *float64
	for _, h := range o.PlumeHeightM {
		if h != nil && (top == nil || *h > *top) {
			top = h
		}
	}
	if top != nil {
		v["plume.max"] = numberText(*top, 0, lang)
	}
	said := func(keys []string) string {
		out := make([]string, len(keys))
		for i, k := range keys {
			out[i] = w[k]
		}
		return listText(out, lang)
	}
	if len(o.PlumeColours) > 0 {
		v["plume.colour"] = said(o.PlumeColours)
	}
	if len(o.PlumeIntensities) > 0 {
		v["plume.density"] = said(o.PlumeIntensities)
	}
	for _, kind := range activityKinds {
		count := 0
		var far *float64
		var parts []string
		for _, p := range o.ByPlace {
			if p.Kind != kind {
				continue
			}
			count += p.Count
			to := p.Place
			if to == "" {
				to = w[p.Direction]
			}
			s := fmt.Sprintf("%s %s %s", numberText(float64(p.Count), 0, lang), w["toward"], to)
			if p.MaxRunout != nil {
				s += fmt.Sprintf(" %s %s m", w["upto"], numberText(*p.MaxRunout, 0, lang))
				if far == nil || *p.MaxRunout > *far {
					far = p.MaxRunout
				}
			}
			parts = append(parts, s)
		}
		v[kind+".count"], v[kind+".list"] = numberText(float64(count), 0, lang), listText(parts, lang)
		if far != nil {
			v[kind+".runout"] = numberText(*far, 0, lang)
		}
	}
}
