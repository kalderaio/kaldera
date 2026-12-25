package gcf

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type vector struct {
	SystemID   string  `json:"system_id"`
	StreamID   string  `json:"stream_id"`
	SampleRate float64 `json:"sample_rate"`
	Traces     []struct {
		StartNS int64   `json:"start_ns"`
		Samples []int32 `json:"samples"`
	} `json:"traces"`
}

// TestObsPyVectors decodes blocks written by ObsPy and compares every sample and start time with what ObsPy
// decodes from the same file. The vectors come from scripts/test/conformance/gen_gcf_vectors.py.
func TestObsPyVectors(t *testing.T) {
	files, _ := filepath.Glob("testdata/*.gcf")
	if len(files) == 0 {
		t.Fatal("no vectors in testdata")
	}
	for _, f := range files {
		name := strings.TrimSuffix(filepath.Base(f), ".gcf")
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(f)
			if err != nil {
				t.Fatal(err)
			}
			js, err := os.ReadFile(strings.TrimSuffix(f, ".gcf") + ".json")
			if err != nil {
				t.Fatal(err)
			}
			var v vector
			if err := json.Unmarshal(js, &v); err != nil {
				t.Fatal(err)
			}
			if len(raw)%BlockLen != 0 {
				t.Fatalf("file size %d is not whole blocks", len(raw))
			}
			var got []int32
			var first time.Time
			for i := 0; i < len(raw); i += BlockLen {
				b, err := Decode(raw[i : i+BlockLen])
				if err != nil {
					t.Fatalf("block %d: %v", i/BlockLen, err)
				}
				if b.Kind != KindData || b.SystemID != v.SystemID || b.StreamID != v.StreamID || b.SampleRate != v.SampleRate {
					t.Fatalf("block %d header: %+v", i/BlockLen, b)
				}
				if i == 0 {
					first = b.Start
				} else {
					want := first.Add(time.Duration(float64(len(got)) / b.SampleRate * float64(time.Second)))
					if !b.Start.Equal(want) {
						t.Fatalf("block %d start %s, want %s (contiguous)", i/BlockLen, b.Start, want)
					}
				}
				got = append(got, b.Samples...)
			}
			var want []int32
			for _, tr := range v.Traces {
				want = append(want, tr.Samples...)
			}
			if first.UnixNano() != v.Traces[0].StartNS {
				t.Fatalf("start %d, ObsPy %d", first.UnixNano(), v.Traces[0].StartNS)
			}
			if len(got) != len(want) {
				t.Fatalf("%d samples, ObsPy %d", len(got), len(want))
			}
			for i := range got {
				if got[i] != want[i] {
					t.Fatalf("sample %d: %d, ObsPy %d", i, got[i], want[i])
				}
			}
		})
	}
}

func TestEncodeRoundTrip(t *testing.T) {
	start := time.Date(2026, 11, 27, 3, 4, 5, 0, time.UTC)
	cases := map[string][]int32{
		"8bit":  ramp(1000, 3),
		"16bit": ramp(500, 1000),
		"32bit": ramp(250, 1<<20),
		"odd":   ramp(101, 1),
		"one":   {42},
	}
	for name, s := range cases {
		t.Run(name, func(t *testing.T) {
			buf, err := EncodeData("OBSV01", "ST01Z2", start, 100, s)
			if err != nil {
				t.Fatal(err)
			}
			b, err := Decode(buf)
			if err != nil {
				t.Fatal(err)
			}
			if !b.Start.Equal(start) || b.SampleRate != 100 || len(b.Samples) != len(s) {
				t.Fatalf("header %+v", b)
			}
			for i := range s {
				if b.Samples[i] != s[i] {
					t.Fatalf("sample %d: %d want %d", i, b.Samples[i], s[i])
				}
			}
		})
	}
}

func TestCorruptionRefused(t *testing.T) {
	start := time.Date(2026, 11, 27, 0, 0, 0, 0, time.UTC)
	buf, err := EncodeData("OBSV01", "ST01Z2", start, 100, ramp(100, 2))
	if err != nil {
		t.Fatal(err)
	}
	bad := append([]byte(nil), buf...)
	bad[16+4+10] ^= 0x01 // flip one difference
	if _, err := Decode(bad); !errors.Is(err, ErrRIC) {
		t.Fatalf("flipped difference: %v, want ErrRIC", err)
	}
	bad = append([]byte(nil), buf...)
	bad[16+4] = 1 // first difference must be zero
	if _, err := Decode(bad); !errors.Is(err, ErrFirstDiff) {
		t.Fatalf("first difference: %v, want ErrFirstDiff", err)
	}
	bad = append([]byte(nil), buf...)
	bad[14] = 3
	if _, err := Decode(bad); !errors.Is(err, ErrCompression) {
		t.Fatalf("compression: %v", err)
	}
	bad = append([]byte(nil), buf...)
	bad[15] = 251
	if _, err := Decode(bad); !errors.Is(err, ErrRecords) {
		t.Fatalf("records: %v", err)
	}
	if _, err := Decode(buf[:10]); !errors.Is(err, ErrShort) {
		t.Fatalf("short: %v", err)
	}
}

func TestStatusBlock(t *testing.T) {
	at := time.Date(2026, 11, 27, 0, 0, 7, 0, time.UTC)
	buf, err := EncodeStatus("OBSV01", "ST0100", at, "GPS: 3D fix, clock locked\r\n")
	if err != nil {
		t.Fatal(err)
	}
	b, err := Decode(buf)
	if err != nil {
		t.Fatal(err)
	}
	if b.Kind != KindStatus || !strings.HasPrefix(string(b.Text), "GPS: 3D fix") || !b.Start.Equal(at) {
		t.Fatalf("status %+v %q", b, b.Text)
	}
}

func TestFractionalStart(t *testing.T) {
	start := time.Date(2026, 11, 27, 0, 0, 0, 0, time.UTC)
	buf, err := EncodeData("OBSV01", "ST01Z2", start, 100, ramp(100, 1))
	if err != nil {
		t.Fatal(err)
	}
	buf[13] = 176                // 1000 Hz, denominator 4
	buf[14] = buf[14] | (3 << 4) // numerator 3: start + 0.75 s
	b, err := Decode(buf)
	if err != nil {
		t.Fatal(err)
	}
	if b.SampleRate != 1000 || !b.Start.Equal(start.Add(750*time.Millisecond)) {
		t.Fatalf("rate %v start %s", b.SampleRate, b.Start)
	}
}

func TestBase36(t *testing.T) {
	for _, s := range []string{"0", "Z", "ST01Z2", "OBSV01", "ZZZZZZ"} {
		v, err := ParseBase36(s)
		if err != nil {
			t.Fatal(err)
		}
		if got := Base36(v); got != s {
			t.Fatalf("%s -> %d -> %s", s, v, got)
		}
	}
	if _, err := ParseBase36("ab-c"); err == nil {
		t.Fatal("accepted invalid character")
	}
}

func TestTimeField(t *testing.T) {
	buf := make([]byte, BlockLen)
	binary.BigEndian.PutUint32(buf[8:], 1<<17|86399)
	buf[14] = 4
	binary.BigEndian.PutUint32(buf[4:], mustB36("ST0100"))
	b, err := Decode(buf)
	if err != nil {
		t.Fatal(err)
	}
	if want := Epoch.Add(24*time.Hour + 86399*time.Second); !b.Start.Equal(want) {
		t.Fatalf("time %s want %s", b.Start, want)
	}
	binary.BigEndian.PutUint32(buf[8:], 86400)
	if _, err := Decode(buf); !errors.Is(err, ErrTime) {
		t.Fatalf("seconds 86400: %v", err)
	}
}

func ramp(n int, step int32) []int32 {
	// Sawtooth: differences stay within 6*step, so the case names match the difference width.
	s := make([]int32, n)
	for i := range s {
		s[i] = int32(i%7-3) * step
	}
	return s
}

func mustB36(s string) uint32 {
	v, err := ParseBase36(s)
	if err != nil {
		panic(err)
	}
	return v
}
