package fdsnws

import (
	"bytes"
	"encoding/binary"
	"io"
	"math"
	"net/http"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/dsp"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

func rec(start time.Time, rate float64, vals ...int32) *mseed3.Record {
	return &mseed3.Record{SID: "FDSN:XX_ST01_00_H_H_Z", Start: start, SampleRate: rate, Samples: vals}
}

func TestStitch(t *testing.T) {
	ms := time.Millisecond
	recs := []*mseed3.Record{ // sorted by start, as ReadRange returns them
		rec(t0.Add(-20*ms), 100, -2, -1, 0, 1), // starts before the window: -2 and -1 are clipped
		rec(t0.Add(20*ms+2*ms), 100, 2, 3),     // continues, with 2 ms of jitter (under half a period)
		rec(t0.Add(30*ms), 100, 3, 4, 5),       // overlaps one sample: its first (3) is dropped
		{SID: "x", Start: t0.Add(40 * ms)},     // a text record is ignored
		rec(t0.Add(200*ms), 100, 9, 10),        // a gap: a new segment
		rec(t0.Add(220*ms), 50, 11, 12),        // a rate change: a new segment
		rec(t0.Add(990*ms), 100, 7, 8),         // runs past the end: 8 is clipped
	}
	segs := stitch(recs, t0, t0.Add(time.Second))
	want := []struct {
		start   time.Duration
		rate    float64
		samples []int32
	}{{0, 100, []int32{0, 1, 2, 3, 4, 5}}, {200 * ms, 100, []int32{9, 10}}, {220 * ms, 50, []int32{11, 12}}, {990 * ms, 100, []int32{7}}}
	if len(segs) != len(want) {
		t.Fatalf("segments: %+v", segs)
	}
	for i, w := range want {
		s := segs[i]
		if !s.Start.Equal(t0.Add(w.start)) || s.Rate != w.rate || len(s.Samples) != len(w.samples) {
			t.Fatalf("segment %d: %+v, want %+v", i, s, w)
		}
		for k := range w.samples {
			if s.Samples[k] != w.samples[k] {
				t.Fatalf("segment %d: %v, want %v", i, s.Samples, w.samples)
			}
		}
	}
}

func TestEncodeWaveform(t *testing.T) {
	b := encodeWaveform([]Segment{{Start: t0.Add(1500 * time.Microsecond), Rate: 100, Samples: []int32{-1, 2147483647}}})
	if string(b[:4]) != "KALW" || b[4] != 1 || binary.LittleEndian.Uint32(b[8:]) != 1 {
		t.Fatalf("header % x", b[:12])
	}
	if ms := math.Float64frombits(binary.LittleEndian.Uint64(b[12:])); ms != float64(t0.UnixMilli())+1.5 {
		t.Fatalf("start %f", ms)
	}
	if r := math.Float64frombits(binary.LittleEndian.Uint64(b[20:])); r != 100 || binary.LittleEndian.Uint32(b[28:]) != 2 {
		t.Fatal("rate or count")
	}
	if int32(binary.LittleEndian.Uint32(b[36:])) != -1 || int32(binary.LittleEndian.Uint32(b[40:])) != 2147483647 || len(b) != 44 {
		t.Fatalf("samples, len %d", len(b))
	}
}

func TestEnvelope(t *testing.T) {
	seg := Segment{Start: t0.Add(5 * time.Millisecond), Rate: 100, Samples: make([]int32, 300)}
	for i := range seg.Samples {
		seg.Samples[i] = int32(i)
	}
	e, err := envelope([]Segment{seg}, t0, 1000, 5, nil)
	if err != nil {
		t.Fatal(err)
	}
	// Bucket 0 holds samples 0..99 (5 ms … 995 ms), bucket 2 samples 200..299, buckets 3 and 4 are empty.
	if e.Min[0] != 0 || e.Max[0] != 99 || e.Min[2] != 200 || e.Max[2] != 299 {
		t.Fatalf("%v %v", e.Min, e.Max)
	}
	if !math.IsInf(float64(e.Min[3]), 1) || !math.IsInf(float64(e.Max[4]), -1) {
		t.Fatal("empty buckets must be +Inf/-Inf")
	}
	b := encodeEnvelope(e)
	if string(b[:4]) != "KALE" || binary.LittleEndian.Uint32(b[16:]) != 1000 || binary.LittleEndian.Uint32(b[20:]) != 5 || len(b) != 24+40 {
		t.Fatalf("encoding % x", b[:24])
	}

	// A filtered envelope of a constant offset plus a 5 Hz sine: the band-pass removes the offset and keeps the sine.
	seg = Segment{Start: t0.Add(-30 * time.Second), Rate: 100, Samples: make([]int32, 9000)}
	for i := range seg.Samples {
		seg.Samples[i] = int32(100000 + 1000*math.Sin(2*math.Pi*5*float64(i)/100))
	}
	sp, _ := dsp.ParseSpec("bp:1:15")
	e, err = envelope([]Segment{seg}, t0, 10_000, 6, &sp)
	if err != nil {
		t.Fatal(err)
	}
	for i := range 6 {
		if math.Abs(float64(e.Max[i])-1000) > 30 || math.Abs(float64(e.Min[i])+1000) > 30 {
			t.Fatalf("bucket %d: %v..%v, want about ±1000", i, e.Min[i], e.Max[i])
		}
	}
}

func TestChartEndpoints(t *testing.T) {
	srv, _ := service(t)
	defer srv.Close()
	base := srv.URL + "/v1/waveform?sid=FDSN:XX_ST01_00_H_H_Z&start=2026-11-28T00:00:00Z&end=2026-11-28T00:00:30Z"
	code, b := get(t, base, "reader-all-000")
	if code != 200 || string(b[:4]) != "KALW" {
		t.Fatalf("waveform %d %q", code, b[:min(len(b), 40)])
	}
	if n := binary.LittleEndian.Uint32(b[8:]); n != 1 || binary.LittleEndian.Uint32(b[28:]) != 3000 {
		t.Fatalf("want one segment of 3000 samples, got %d segments", n)
	}
	if code, _ := get(t, base, "reader-st02-000"); code != 204 {
		t.Fatalf("a stream the caller cannot read: %d", code)
	}
	if code, _ := get(t, base, ""); code != 401 {
		t.Fatalf("anonymous: %d", code)
	}

	env := srv.URL + "/v1/envelope?sid=FDSN:XX_ST01_00_H_H_Z&start=2026-11-28T00:00:00Z&end=2026-11-28T00:01:00Z&bucket_ms=1000"
	code, b = get(t, env, "reader-all-000")
	if code != 200 || string(b[:4]) != "KALE" || binary.LittleEndian.Uint32(b[20:]) != 60 {
		t.Fatalf("envelope %d", code)
	}
	// Bucket 0 holds samples 0..99 of the first record: k*7 for k in 0..99.
	mn := math.Float32frombits(binary.LittleEndian.Uint32(b[24:]))
	mx := math.Float32frombits(binary.LittleEndian.Uint32(b[24+60*4:]))
	if mn != 0 || mx != 99*7 {
		t.Fatalf("bucket 0: %v..%v", mn, mx)
	}
	for name, q := range map[string]string{
		"misaligned start": "&start=2026-11-28T00:00:00.5Z&end=2026-11-28T00:01:00Z&bucket_ms=1000",
		"bad bucket":       "&start=2026-11-28T00:00:00Z&end=2026-11-28T00:01:00Z&bucket_ms=0",
		"bad filter":       "&start=2026-11-28T00:00:00Z&end=2026-11-28T00:01:00Z&bucket_ms=1000&filter=bp:20:1",
		"too wide":         "&start=2026-11-01T00:00:00Z&end=2026-11-28T00:00:00Z&bucket_ms=60000",
	} {
		if code, _ := get(t, srv.URL+"/v1/envelope?sid=FDSN:XX_ST01_00_H_H_Z"+q, "reader-all-000"); code < 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
	code, _ = get(t, env+"&filter=bp:0.5:15", "reader-all-000")
	if code != 200 {
		t.Fatalf("filtered: %d", code)
	}
}

func TestChartCache(t *testing.T) {
	srv, _ := service(t) // its clock is an hour after the data: the window is settled
	defer srv.Close()
	url := srv.URL + "/v1/envelope?sid=FDSN:XX_ST01_00_H_H_Z&start=2026-11-28T00:00:00Z&end=2026-11-28T00:01:00Z&bucket_ms=1000&filter=bp:1:15"
	state := func(token string) (int, string, []byte) {
		req, _ := http.NewRequest("GET", url, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header.Get("X-Chart-Cache"), b
	}
	c1, s1, b1 := state("reader-all-000")
	c2, s2, b2 := state("reader-all-000")
	if c1 != 200 || s1 != "miss" || c2 != 200 || s2 != "hit" || !bytes.Equal(b1, b2) {
		t.Fatalf("first %d %q, second %d %q, same body %v", c1, s1, c2, s2, bytes.Equal(b1, b2))
	}
	// A cached body is still only served to a caller who may read the stream.
	if c, _, _ := state("reader-st02-000"); c != 204 {
		t.Fatalf("access is checked before the cache: %d", c)
	}

	c := newChartCache(100)
	c.put("a", make([]byte, 20), nil)
	c.put("b", make([]byte, 20), nil)
	c.get("a")
	c.put("c", make([]byte, 20), nil)
	c.put("d", make([]byte, 20), nil)
	c.put("e", make([]byte, 20), nil) // exactly 100 bytes: all fit
	c.put("f", make([]byte, 20), nil) // over 100 bytes: the least recently used (b) goes first
	if _, ok := c.get("b"); ok {
		t.Fatal("b should have been evicted")
	}
	if _, ok := c.get("a"); !ok {
		t.Fatal("a was used recently and must stay")
	}
	c.put("huge", make([]byte, 60), nil) // more than a quarter of the budget: not cached
	if _, ok := c.get("huge"); ok {
		t.Fatal("a huge body must not be cached")
	}
}
