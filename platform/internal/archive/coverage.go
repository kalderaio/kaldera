package archive

import (
	"context"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Span is a stretch of continuous data.
type Span struct {
	Start      time.Time
	End        time.Time // time of the last sample
	SampleRate float64
	Records    int
}

// Coverer answers availability without reading samples. The S3 backend uses its index; other stores fall back
// to Spans over ReadRange.
type Coverer interface {
	Coverage(ctx context.Context, sid string, start, end time.Time) ([]Span, error)
}

// Coverage merges index entries into continuous spans.
func (s *S3) Coverage(ctx context.Context, sid string, start, end time.Time) ([]Span, error) {
	es, err := s.Idx.Overlapping(ctx, sid, start, end)
	if err != nil {
		return nil, err
	}
	type iv struct {
		start, end time.Time
		rate       float64
	}
	ivs := make([]iv, 0, len(es))
	for _, e := range es {
		rate := 0.0
		if e.Samples > 1 && e.End.After(e.Start) {
			rate = float64(e.Samples-1) / e.End.Sub(e.Start).Seconds()
		}
		ivs = append(ivs, iv{e.Start, e.End, rate})
	}
	sort.Slice(ivs, func(i, j int) bool { return ivs[i].start.Before(ivs[j].start) })
	var out []Span
	for _, v := range ivs {
		if n := len(out); n > 0 && contiguous(out[n-1].End, v.start, out[n-1].SampleRate) {
			if v.end.After(out[n-1].End) {
				out[n-1].End = v.end
			}
			out[n-1].Records++
			continue
		}
		out = append(out, Span{Start: v.start, End: v.end, SampleRate: v.rate, Records: 1})
	}
	return out, nil
}

// contiguous reports whether a record starting at next follows one ending at last with no gap: within 1.5 sample
// periods (overlaps count as contiguous).
func contiguous(last, next time.Time, rate float64) bool {
	if rate <= 0 {
		return !next.After(last)
	}
	return next.Sub(last) <= time.Duration(1.5*float64(time.Second)/rate)
}

// RecordSpans computes spans from decoded records sorted by start, for stores without an index.
func RecordSpans(recs []*mseed3.Record) []Span {
	var out []Span
	for _, r := range recs {
		st, en, rate := r.Start, r.End(), r.SampleRate
		if n := len(out); n > 0 && contiguous(out[n-1].End, st, rate) {
			if en.After(out[n-1].End) {
				out[n-1].End = en
			}
			out[n-1].Records++
			continue
		}
		out = append(out, Span{Start: st, End: en, SampleRate: rate, Records: 1})
	}
	return out
}
