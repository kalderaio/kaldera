package fdsnws

import (
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/dsp"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Binary endpoints for the analysis charts. They carry exactly what a chart draws and
// nothing else, so a browser worker can decode them straight into typed arrays:
//
//	GET /v1/waveform?sid=&start=&end=                       raw samples, stitched into contiguous segments
//	GET /v1/envelope?sid=&start=&end=&bucket_ms=&filter=    min and max per bucket, buckets aligned to the epoch
//
// waveform: "KALW" u8 version=1, u8 pad[3], u32 segments,
//
//	per segment: f64 start_ms, f64 sample_rate, u32 n, u32 pad, i32 samples[n]
//
// envelope: "KALE" u8 version=1, u8 pad[3], f64 start_ms, u32 bucket_ms, u32 n, f32 min[n], f32 max[n]
// (a bucket without data has min = +Inf and max = -Inf).
//
// All little-endian. 404 never happens: a stream the caller may not read, or a window without data, is 204.

const (
	maxWaveformSamples = 4_000_000
	maxEnvelopeBuckets = 200_000
	envelopeWindow     = 48 * time.Hour
	filterSettle       = 30 * time.Second
	// A window that ended this long ago no longer changes (late records are rare and small); the browser may keep it.
	settledAfter = 10 * time.Minute
)

// Segment is a run of samples with no gap.
type Segment struct {
	Start   time.Time
	Rate    float64
	Samples []int32
}

// stitch joins records into segments inside [start, end). A record continues the previous segment when its first
// sample falls within half a sample period of the next expected one; samples overlapping what is already held are
// dropped (records are distinct, but two may overlap by a few samples after a gateway switch).
func stitch(recs []*mseed3.Record, start, end time.Time) []Segment {
	var out []Segment
	for _, r := range recs {
		if r.SampleRate <= 0 || len(r.Samples) == 0 {
			continue
		}
		period := float64(time.Second) / r.SampleRate
		s := r.Samples
		t0 := r.Start
		// Clip to the window.
		if skip := int(math.Ceil(float64(start.Sub(t0)) / period)); skip > 0 {
			if skip >= len(s) {
				continue
			}
			s = s[skip:]
			t0 = t0.Add(mseed3.SampleOffset(skip, r.SampleRate))
		}
		if keep := int(math.Ceil(float64(end.Sub(t0)) / period)); keep < len(s) {
			if keep <= 0 {
				continue
			}
			s = s[:keep]
		}
		if n := len(out); n > 0 {
			seg := &out[n-1]
			if seg.Rate == r.SampleRate {
				next := seg.Start.Add(mseed3.SampleOffset(len(seg.Samples), seg.Rate))
				d := float64(t0.Sub(next)) / period // in samples
				if d < -0.5 {                       // overlap: drop what is already held
					drop := int(math.Round(-d))
					if drop >= len(s) {
						continue
					}
					s = s[drop:]
					d += float64(drop)
				}
				if math.Abs(d) <= 0.5 {
					seg.Samples = append(seg.Samples, s...)
					continue
				}
			}
		}
		out = append(out, Segment{Start: t0, Rate: r.SampleRate, Samples: append([]int32(nil), s...)})
	}
	return out
}

func encodeWaveform(segs []Segment) []byte {
	n := 12
	for _, s := range segs {
		n += 24 + 4*len(s.Samples)
	}
	b := make([]byte, 0, n)
	b = append(b, 'K', 'A', 'L', 'W', 1, 0, 0, 0)
	b = binary.LittleEndian.AppendUint32(b, uint32(len(segs)))
	for _, s := range segs {
		b = binary.LittleEndian.AppendUint64(b, math.Float64bits(float64(s.Start.UnixNano())/1e6))
		b = binary.LittleEndian.AppendUint64(b, math.Float64bits(s.Rate))
		b = binary.LittleEndian.AppendUint32(b, uint32(len(s.Samples)))
		b = binary.LittleEndian.AppendUint32(b, 0)
		for _, v := range s.Samples {
			b = binary.LittleEndian.AppendUint32(b, uint32(v))
		}
	}
	return b
}

// Envelope is min and max per bucket.
type Envelope struct {
	Start    time.Time
	BucketMS int64
	Min, Max []float32
}

// envelope buckets segments over [start, start + n·bucket). With a filter, each segment is demeaned and filtered
// causally from rest; the caller reads filterSettle earlier so the transient has decayed by start.
func envelope(segs []Segment, start time.Time, bucketMS int64, n int, filter *dsp.Spec) (Envelope, error) {
	e := Envelope{Start: start, BucketMS: bucketMS, Min: make([]float32, n), Max: make([]float32, n)}
	for i := range e.Min {
		e.Min[i], e.Max[i] = float32(math.Inf(1)), float32(math.Inf(-1))
	}
	bucketNs := float64(bucketMS) * 1e6
	startNs := float64(start.UnixNano())
	var buf []float64
	for _, s := range segs {
		buf = buf[:0]
		for _, v := range s.Samples {
			buf = append(buf, float64(v))
		}
		if filter != nil {
			sos, err := dsp.Design(*filter, s.Rate)
			if err != nil {
				return e, err
			}
			mean := 0.0
			for _, v := range buf {
				mean += v
			}
			mean /= float64(len(buf))
			for i := range buf {
				buf[i] -= mean
			}
			dsp.NewFilter(sos).Process(buf)
		}
		t0 := float64(s.Start.UnixNano())
		step := 1e9 / s.Rate
		for i, v := range buf {
			k := int(math.Floor((t0 + float64(i)*step - startNs) / bucketNs))
			if k < 0 || k >= n {
				continue
			}
			f := float32(v)
			if f < e.Min[k] {
				e.Min[k] = f
			}
			if f > e.Max[k] {
				e.Max[k] = f
			}
		}
	}
	return e, nil
}

func encodeEnvelope(e Envelope) []byte {
	b := make([]byte, 0, 24+8*len(e.Min))
	b = append(b, 'K', 'A', 'L', 'E', 1, 0, 0, 0)
	b = binary.LittleEndian.AppendUint64(b, math.Float64bits(float64(e.Start.UnixNano())/1e6))
	b = binary.LittleEndian.AppendUint32(b, uint32(e.BucketMS))
	b = binary.LittleEndian.AppendUint32(b, uint32(len(e.Min)))
	for _, v := range e.Min {
		b = binary.LittleEndian.AppendUint32(b, math.Float32bits(v))
	}
	for _, v := range e.Max {
		b = binary.LittleEndian.AppendUint32(b, math.Float32bits(v))
	}
	return b
}

// chartRequest is what both endpoints check: the caller, the stream, and the window.
func (s *Service) chartRequest(w http.ResponseWriter, r *http.Request, maxWindow time.Duration) (sid string, start, end time.Time, ok bool) {
	_, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.streams.read")
	if !ok {
		return "", start, end, false
	}
	q := r.URL.Query()
	sid = q.Get("sid")
	if _, err := mseed3.ParseSID(sid); err != nil {
		jsonError(w, http.StatusBadRequest, err.Error())
		return "", start, end, false
	}
	start, err1 := time.Parse(time.RFC3339Nano, q.Get("start"))
	end, err2 := time.Parse(time.RFC3339Nano, q.Get("end"))
	if err1 != nil || err2 != nil || !start.Before(end) {
		jsonError(w, http.StatusBadRequest, "start and end must be RFC 3339 times with start before end")
		return "", start, end, false
	}
	if end.Sub(start) > maxWindow {
		jsonError(w, http.StatusRequestEntityTooLarge, "the window may span at most "+maxWindow.String())
		return "", start, end, false
	}
	if !readable.Has(dataaccess.StreamID(sid)) {
		w.WriteHeader(http.StatusNoContent)
		return "", start, end, false
	}
	idx := inventory.NewIndex(s.inv())
	epoch, err := idx.Find(sid, start)
	if err != nil {
		epoch, err = idx.Find(sid, end.Add(-time.Nanosecond))
	}
	if err != nil {
		w.WriteHeader(http.StatusNoContent)
		return "", start, end, false
	}
	if !inventory.Sampled(epoch.Kind) {
		jsonError(w, http.StatusBadRequest, "waveforms are available for waveform and scalar streams only")
		return "", start, end, false
	}
	return sid, start.UTC(), end.UTC(), true
}

func (s *Service) waveform(w http.ResponseWriter, r *http.Request) {
	sid, start, end, ok := s.chartRequest(w, r, 6*time.Hour)
	if !ok {
		return
	}
	key := fmt.Sprintf("w|%s|%d|%d", sid, start.UnixNano(), end.UnixNano())
	if s.serveCached(w, r, key, "application/vnd.kaldera.waveform") {
		return
	}
	recs, err := s.Store.ReadRange(r.Context(), sid, start, end)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "archive read failed")
		return
	}
	segs := stitch(recs, start, end)
	total := 0
	for _, sg := range segs {
		total += len(sg.Samples)
	}
	if total == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if total > maxWaveformSamples {
		jsonError(w, http.StatusRequestEntityTooLarge, "too many samples; ask for a shorter window or use /v1/envelope")
		return
	}
	s.writeBinary(w, r, end, "application/vnd.kaldera.waveform", encodeWaveform(segs), key)
}

func (s *Service) envelopeHandler(w http.ResponseWriter, r *http.Request) {
	sid, start, end, ok := s.chartRequest(w, r, envelopeWindow)
	if !ok {
		return
	}
	q := r.URL.Query()
	bucketMS, err := strconv.ParseInt(q.Get("bucket_ms"), 10, 64)
	if err != nil || bucketMS < 1 || bucketMS > 3_600_000 {
		jsonError(w, http.StatusBadRequest, "bucket_ms must be 1 to 3600000")
		return
	}
	if start.UnixMilli()%bucketMS != 0 || start.Nanosecond()%int(time.Millisecond) != 0 {
		jsonError(w, http.StatusBadRequest, "start must be a multiple of bucket_ms since the epoch, so buckets are shared between requests")
		return
	}
	n := int((end.Sub(start).Milliseconds() + bucketMS - 1) / bucketMS)
	if n > maxEnvelopeBuckets {
		jsonError(w, http.StatusRequestEntityTooLarge, "too many buckets; use a larger bucket_ms")
		return
	}
	key := fmt.Sprintf("e|%s|%d|%d|%d|%s", sid, start.UnixNano(), end.UnixNano(), bucketMS, strings.TrimSpace(q.Get("filter")))
	if s.serveCached(w, r, key, "application/vnd.kaldera.envelope") {
		return
	}
	var filter *dsp.Spec
	readFrom := start
	if f := strings.TrimSpace(q.Get("filter")); f != "" {
		sp, err := dsp.ParseSpec(f)
		if err != nil {
			jsonError(w, http.StatusBadRequest, err.Error())
			return
		}
		filter = &sp
		readFrom = start.Add(-filterSettle)
	}
	recs, err := s.Store.ReadRange(r.Context(), sid, readFrom, end)
	if err != nil {
		jsonError(w, http.StatusInternalServerError, "archive read failed")
		return
	}
	segs := stitch(recs, readFrom, end)
	total := 0
	for _, sg := range segs {
		total += len(sg.Samples)
	}
	if total == 0 {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if total > maxSeriesSamples {
		jsonError(w, http.StatusRequestEntityTooLarge, "too many samples; ask for a shorter window")
		return
	}
	env, err := envelope(segs, start, bucketMS, n, filter)
	if err != nil {
		jsonError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.writeBinary(w, r, end, "application/vnd.kaldera.envelope", encodeEnvelope(env), key)
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) cache() *chartCache {
	s.cacheOnce.Do(func() {
		n := s.ChartCacheBytes
		if n == 0 {
			n = 256 << 20
		}
		s.charts = newChartCache(n)
	})
	return s.charts
}

// serveCached answers from the chart cache when it holds key (only settled windows are ever stored).
func (s *Service) serveCached(w http.ResponseWriter, r *http.Request, key, ctype string) bool {
	e, ok := s.cache().get(key)
	if !ok {
		return false
	}
	s.send(w, r, ctype, "private, max-age=86400", e.plain, e.gz, "hit")
	return true
}

// writeBinary sends a chart body, gzipped when the client accepts it. A settled window (ended more than
// settledAfter ago) is cacheable by the browser and kept in the server's chart cache under key.
func (s *Service) writeBinary(w http.ResponseWriter, r *http.Request, end time.Time, ctype string, body []byte, key string) {
	var gz []byte
	if len(body) > 1024 {
		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestSpeed)
		_, _ = zw.Write(body)
		_ = zw.Close()
		gz = buf.Bytes()
	}
	if s.now().Sub(end) > settledAfter {
		s.cache().put(key, body, gz)
		s.send(w, r, ctype, "private, max-age=86400", body, gz, "miss")
		return
	}
	s.send(w, r, ctype, "no-store", body, gz, "")
}

func (s *Service) send(w http.ResponseWriter, r *http.Request, ctype, cacheControl string, plain, gz []byte, cacheState string) {
	h := w.Header()
	h.Set("Content-Type", ctype)
	h.Set("Vary", "Accept-Encoding, Authorization")
	h.Set("Cache-Control", cacheControl)
	if cacheState != "" {
		h.Set("X-Chart-Cache", cacheState)
	}
	body := plain
	if gz != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		body = gz
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}
