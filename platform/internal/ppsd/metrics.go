package ppsd

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"time"
)

// Segment is one channel's PSD for the hour from Start.
type Segment struct {
	SID      string
	Start    time.Time
	Curve    Curve
	Response string
	Windows  int
}

// Grid is a series on the whole period grid (GridLen values, NaN where there is none); it encodes as JSON numbers
// rounded to 0.1 dB, null for NaN.
type Grid []float64

func (g Grid) MarshalJSON() ([]byte, error) {
	b := make([]byte, 0, len(g)*7+2)
	b = append(b, '[')
	for i, v := range g {
		if i > 0 {
			b = append(b, ',')
		}
		if math.IsNaN(v) || math.IsInf(v, 0) {
			b = append(b, "null"...)
		} else {
			b = strconv.AppendFloat(b, math.Round(v*10)/10, 'f', -1, 64)
		}
	}
	return append(b, ']'), nil
}

func (g *Grid) UnmarshalJSON(b []byte) error {
	var xs []*float64
	if err := json.Unmarshal(b, &xs); err != nil {
		return err
	}
	*g = make(Grid, len(xs))
	for i, x := range xs {
		(*g)[i] = math.NaN()
		if x != nil {
			(*g)[i] = *x
		}
	}
	return nil
}

func nanGrid() Grid {
	g := make(Grid, GridLen)
	for i := range g {
		g[i] = math.NaN()
	}
	return g
}

// OnGrid places a curve on the whole grid.
func (c Curve) OnGrid() Grid {
	g := nanGrid()
	for i, v := range c.DB {
		if j := c.K0 - KMin + i; j >= 0 && j < GridLen {
			g[j] = v
		}
	}
	return g
}

// Models are the NLNM and NHNM on the grid.
func Models() (Grid, Grid) {
	lo, hi := nanGrid(), nanGrid()
	for i := range lo {
		p := Period(KMin + i)
		lo[i], hi[i] = NLNM(p), NHNM(p)
	}
	return lo, hi
}

// BandLevel is a band's noise level: the median PSD averaged over the band's grid periods.
type BandLevel struct {
	Name string   `json:"name"`
	DB   *float64 `json:"db"`
}

// Summary is what a set of segments says about a channel.
type Summary struct {
	Segments int  `json:"segments"`
	Median   Grid `json:"median"`
	Mode     Grid `json:"mode"`
	P10      Grid `json:"p10"`
	P90      Grid `json:"p90"`
	// NLNMDistanceDB is the median's mean height above the NLNM over the periods it covers from 0.1 s.
	NLNMDistanceDB *float64    `json:"nlnm_distance_db"`
	BelowNLNMPct   *float64    `json:"below_nlnm_pct"`
	AboveNHNMPct   *float64    `json:"above_nhnm_pct"`
	Bands          []BandLevel `json:"bands"`
}

// columns gathers each grid period's values across segments.
func columns(segs []Segment) [][]float64 {
	cols := make([][]float64, GridLen)
	for _, s := range segs {
		for i, v := range s.Curve.DB {
			j := s.Curve.K0 - KMin + i
			if j >= 0 && j < GridLen && !math.IsNaN(v) {
				cols[j] = append(cols[j], v)
			}
		}
	}
	return cols
}

func quantile(sorted []float64, q float64) float64 {
	if len(sorted) == 0 {
		return math.NaN()
	}
	pos := q * float64(len(sorted)-1)
	a := int(math.Floor(pos))
	b := min(a+1, len(sorted)-1)
	return sorted[a] + (sorted[b]-sorted[a])*(pos-float64(a))
}

func ptr(v float64) *float64 {
	if math.IsNaN(v) {
		return nil
	}
	r := math.Round(v*10) / 10
	return &r
}

// Summarize computes the median, mode (centre of the fullest 1 dB bin), 10th and 90th percentiles, the distances
// from the noise models and the band levels.
func Summarize(segs []Segment, bands []Band) Summary {
	s := Summary{Segments: len(segs), Median: nanGrid(), Mode: nanGrid(), P10: nanGrid(), P90: nanGrid(), Bands: []BandLevel{}}
	for j, col := range columns(segs) {
		if len(col) == 0 {
			continue
		}
		sort.Float64s(col)
		s.Median[j], s.P10[j], s.P90[j] = quantile(col, 0.5), quantile(col, 0.1), quantile(col, 0.9)
		counts := map[int]int{}
		best, bestN := 0, 0
		for _, v := range col {
			b := int(math.Floor(v))
			counts[b]++
			if counts[b] > bestN || (counts[b] == bestN && b < best) {
				best, bestN = b, counts[b]
			}
		}
		s.Mode[j] = float64(best) + 0.5
	}
	lo, hi := Models()
	var dist float64
	var n, below, above int
	for j, v := range s.Median {
		if math.IsNaN(v) || math.IsNaN(lo[j]) {
			continue
		}
		n++
		dist += v - lo[j]
		if v < lo[j] {
			below++
		}
		if v > hi[j] {
			above++
		}
	}
	if n > 0 {
		s.NLNMDistanceDB = ptr(dist / float64(n))
		s.BelowNLNMPct = ptr(100 * float64(below) / float64(n))
		s.AboveNHNMPct = ptr(100 * float64(above) / float64(n))
	}
	for _, b := range bands {
		s.Bands = append(s.Bands, BandLevel{Name: b.Name, DB: ptr(bandMean(s.Median, b))})
	}
	return s
}

func bandMean(g Grid, b Band) float64 {
	var sum float64
	var n int
	for j, v := range g {
		p := Period(KMin + j)
		if p >= b.MinPeriodS && p <= b.MaxPeriodS && !math.IsNaN(v) {
			sum += v
			n++
		}
	}
	if n == 0 {
		return math.NaN()
	}
	return sum / float64(n)
}

// HistRow is one grid period's histogram: Counts[i] segments fell in the dB bin Offset+i above DBMin.
type HistRow struct {
	Offset int      `json:"o"`
	Counts []uint32 `json:"c"`
}

// Histogram is the PPSD: per grid period, how many segments fell in each 1 dB bin from DBMin to DBMax.
func Histogram(segs []Segment) []HistRow {
	rows := make([]HistRow, GridLen)
	bins := DBMax - DBMin
	full := make([]uint32, bins)
	for j, col := range columns(segs) {
		clear(full)
		first, last := bins, -1
		for _, v := range col {
			b := int(math.Floor(v)) - DBMin
			if b < 0 || b >= bins {
				continue
			}
			full[b]++
			first, last = min(first, b), max(last, b)
		}
		rows[j] = HistRow{Counts: []uint32{}}
		if last >= first {
			rows[j] = HistRow{Offset: first, Counts: append([]uint32(nil), full[first:last+1]...)}
		}
	}
	return rows
}

// TimeOfDay is the median PSD per half hour of the UTC day (by segment centre) and grid period: 48 rows.
func TimeOfDay(segs []Segment) []Grid {
	byHalf := make([][]Segment, 48)
	for _, s := range segs {
		c := s.Start.Add(Half).UTC()
		h := c.Hour()*2 + c.Minute()/30
		byHalf[h] = append(byHalf[h], s)
	}
	out := make([]Grid, 48)
	for h, ss := range byHalf {
		out[h] = nanGrid()
		for j, col := range columns(ss) {
			if len(col) > 0 {
				sort.Float64s(col)
				out[h][j] = quantile(col, 0.5)
			}
		}
	}
	return out
}

// BandPoint is one segment's band levels (the segment's own PSD averaged over each band), in the order of the bands.
type BandPoint struct {
	Start time.Time  `json:"start"`
	DB    []*float64 `json:"db"`
}

func BandSeries(segs []Segment, bands []Band) []BandPoint {
	out := make([]BandPoint, 0, len(segs))
	for _, s := range segs {
		g := s.Curve.OnGrid()
		p := BandPoint{Start: s.Start.UTC(), DB: make([]*float64, len(bands))}
		for i, b := range bands {
			p.DB[i] = ptr(bandMean(g, b))
		}
		out = append(out, p)
	}
	return out
}

// Flag kinds raised from the PSD.
const (
	FlagDead  = "psd-dead"
	FlagNoisy = "psd-noisy"
)

type Flag struct {
	Kind     string    `json:"kind"`
	Severity string    `json:"severity"`
	Since    time.Time `json:"since"`
	Detail   string    `json:"detail"`
}

// judge returns the flags a summary raises: dead (a fault) when the median sits below the NLNM, which no working
// sensor reads, at DeadPct of its periods or more; noisy (a warning) when it sits above the NHNM at NoisyPct or more.
func judge(s Summary, cfg Config) (dead, noisy string) {
	if s.Segments < 2 || s.BelowNLNMPct == nil {
		return "", ""
	}
	hours := strconv.Itoa(cfg.FlagHours) + " h"
	if *s.BelowNLNMPct >= cfg.DeadPct {
		dead = "median PSD below the NLNM at " + strconv.FormatFloat(*s.BelowNLNMPct, 'f', 0, 64) + "% of periods over " + hours
	}
	if *s.AboveNHNMPct >= cfg.NoisyPct {
		noisy = "median PSD above the NHNM at " + strconv.FormatFloat(*s.AboveNHNMPct, 'f', 0, 64) + "% of periods over " + hours
	}
	return dead, noisy
}
