package mseed3

import (
	"bytes"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type vector struct {
	SID      string  `json:"sid"`
	StartNS  int64   `json:"start_ns"`
	Rate     float64 `json:"rate"`
	Flags    byte    `json:"flags"`
	Encoding byte    `json:"encoding"`
	Samples  []int32 `json:"samples"`
}

// TestLibmseedVectors decodes records written by libmseed, then re-encodes the same samples and requires
// byte-identical output for the encodings we write (Steim-2 and int32).
func TestLibmseedVectors(t *testing.T) {
	files, _ := filepath.Glob("testdata/*.mseed3")
	if len(files) == 0 {
		t.Fatal("no vectors")
	}
	for _, f := range files {
		name := strings.TrimSuffix(filepath.Base(f), ".mseed3")
		t.Run(name, func(t *testing.T) {
			raw, _ := os.ReadFile(f)
			js, _ := os.ReadFile(strings.TrimSuffix(f, ".mseed3") + ".json")
			var v vector
			if err := json.Unmarshal(js, &v); err != nil {
				t.Fatal(err)
			}
			r, n, err := Decode(raw)
			if err != nil {
				t.Fatal(err)
			}
			if n != len(raw) || r.SID != v.SID || r.Start.UnixNano() != v.StartNS || r.SampleRate != v.Rate ||
				r.Flags != v.Flags || r.Encoding != v.Encoding {
				t.Fatalf("header mismatch: %+v (len %d of %d)", r, n, len(raw))
			}
			if !equal(r.Samples, v.Samples) {
				t.Fatal("samples differ from libmseed")
			}
			if v.Encoding == EncodingSteim1 {
				return // decode only
			}
			re := &Record{SID: v.SID, Start: time.Unix(0, v.StartNS).UTC(), SampleRate: v.Rate, Flags: v.Flags,
				PubVersion: 1, Encoding: v.Encoding, Samples: v.Samples}
			out, err := Encode(re)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(out, raw) {
				t.Fatalf("re-encoded record differs from libmseed (%d vs %d bytes)", len(out), len(raw))
			}
		})
	}
}

func TestRoundTripRandom(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	start := time.Date(2026, 11, 27, 23, 59, 59, 990000000, time.UTC)
	for iter := 0; iter < 500; iter++ {
		n := 1 + rng.IntN(1200)
		s := make([]int32, n)
		scale := []int32{3, 100, 1 << 14, 1 << 28}[rng.IntN(4)]
		for i := range s {
			if i == 0 {
				s[i] = rng.Int32()
			} else {
				s[i] = s[i-1] + rng.Int32N(2*scale) - scale
			}
		}
		r := &Record{SID: "FDSN:XX_STN01_00_H_H_Z", Start: start, SampleRate: 100, Samples: s}
		b, err := Encode(r)
		if err != nil {
			t.Fatal(err)
		}
		got, _, err := Decode(b)
		if err != nil {
			t.Fatalf("iter %d: %v", iter, err)
		}
		if !equal(got.Samples, s) || !got.Start.Equal(start) {
			t.Fatalf("iter %d: round trip mismatch", iter)
		}
	}
}

func TestFallbackToInt32(t *testing.T) {
	r := &Record{SID: "FDSN:XX_STN01_00_H_H_Z", Start: time.Unix(1, 0), SampleRate: 100,
		Samples: []int32{-2147483648, 2147483647, 0}}
	b, err := Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	if r.Encoding != EncodingInt32 {
		t.Fatalf("encoding %d, want int32 fallback", r.Encoding)
	}
	got, _, err := Decode(b)
	if err != nil || !equal(got.Samples, r.Samples) {
		t.Fatalf("decode %v %v", got, err)
	}
}

func TestCorruption(t *testing.T) {
	r := &Record{SID: "FDSN:XX_STN01_00_H_H_Z", Start: time.Unix(1, 0), SampleRate: 100, Samples: []int32{1, 2, 3}}
	b, _ := Encode(r)
	bad := append([]byte(nil), b...)
	bad[len(bad)-5] ^= 0x10
	if _, _, err := Decode(bad); !errors.Is(err, ErrCRC) {
		t.Fatalf("flipped bit: %v", err)
	}
	if _, _, err := Decode(b[:len(b)-1]); !errors.Is(err, ErrShort) {
		t.Fatalf("truncated: %v", err)
	}
	if _, _, err := Decode(append([]byte("XS"), b[2:]...)); !errors.Is(err, ErrMagic) {
		t.Fatalf("magic: %v", err)
	}
}

func TestSplit(t *testing.T) {
	var all []byte
	for i := 0; i < 3; i++ {
		b, _ := Encode(&Record{SID: "FDSN:XX_STN01_00_H_H_Z", Start: time.Unix(int64(i), 0), SampleRate: 100,
			Samples: []int32{int32(i), 2, 3}})
		all = append(all, b...)
	}
	recs, err := Split(all)
	if err != nil || len(recs) != 3 {
		t.Fatalf("split: %d %v", len(recs), err)
	}
	if _, err := Split(all[:len(all)-2]); err == nil {
		t.Fatal("split accepted a torn record")
	}
}

func equal(a, b []int32) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTextRecord(t *testing.T) {
	r := &Record{SID: "FDSN:XX_STN01__L_O_G", Start: time.Unix(100, 0), Encoding: EncodingText, Text: []byte("GPS: locked")}
	b, err := Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	got, _, err := Decode(b)
	if err != nil || string(got.Text) != "GPS: locked" || got.Encoding != EncodingText || got.SampleRate != 0 {
		t.Fatalf("text record: %+v %v", got, err)
	}
}
