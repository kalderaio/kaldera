package mseed3

import (
	"encoding/binary"
	"errors"
	"math/rand/v2"
	"strings"
	"testing"
	"time"
)

const testSID = "FDSN:XX_STN01_00_H_H_Z"

func decodeAllV2(t *testing.T, recs [][]byte) []*Record {
	t.Helper()
	var out []*Record
	for i, b := range recs {
		r, n, err := DecodeV2(b)
		if err != nil {
			t.Fatalf("record %d: %v", i, err)
		}
		if n != len(b) {
			t.Fatalf("record %d: consumed %d of %d bytes", i, n, len(b))
		}
		out = append(out, r)
	}
	return out
}

func TestDecodeV2RoundTrip(t *testing.T) {
	rng := rand.New(rand.NewPCG(5, 6))
	start := time.Date(2026, 3, 9, 23, 59, 58, 123456000, time.UTC)
	walk := func(n int) []int32 {
		s := make([]int32, n)
		for i := 1; i < n; i++ {
			s[i] = s[i-1] + rng.Int32N(2001) - 1000
		}
		return s
	}
	for _, tc := range []struct {
		rate    float64
		samples []int32
	}{
		{100, walk(3000)},
		{0.1, walk(50)},
		{1.0 / 30, walk(20)},
		{2.5, walk(400)},
		{100, []int32{0, 1 << 30, -(1 << 30), 7, 7, 8}}, // differences wider than 30 bits: int32 records
	} {
		recs, _, err := EncodeV2(&Record{SID: testSID, Start: start, SampleRate: tc.rate, Samples: tc.samples, Flags: FlagClockLocked}, V2RecordLength, 1)
		if err != nil {
			t.Fatal(err)
		}
		var got []int32
		encs := map[byte]bool{}
		for i, r := range decodeAllV2(t, recs) {
			want := start.Add(SampleOffset(len(got), tc.rate)).Truncate(time.Microsecond)
			if r.SID != testSID || r.SampleRate != tc.rate || !r.Start.Equal(want) || r.Flags != FlagClockLocked || r.PubVersion != 1 {
				t.Fatalf("rate %v record %d: %s %s %v flags %d, want start %s", tc.rate, i, r.SID, r.Start, r.SampleRate, r.Flags, want)
			}
			encs[r.Encoding] = true
			got = append(got, r.Samples...)
		}
		if !equal(got, tc.samples) {
			t.Fatalf("rate %v: samples differ", tc.rate)
		}
		if tc.samples[1] == 1<<30 && !encs[EncodingInt32] {
			t.Fatal("the int32 fallback was not exercised")
		}
	}
}

func TestDecodeV2Text(t *testing.T) {
	text := strings.Repeat("Clock unlocked. ", 60)
	start := time.Date(2026, 1, 2, 3, 4, 5, 678901000, time.UTC)
	recs, _, err := EncodeV2(&Record{SID: "FDSN:XX_ST01__L_O_G", Start: start, Encoding: EncodingText, Text: []byte(text)}, 512, 1)
	if err != nil {
		t.Fatal(err)
	}
	var got string
	for _, r := range decodeAllV2(t, recs) {
		if r.Encoding != EncodingText || r.SampleRate != 0 || r.Samples != nil || r.SID != "FDSN:XX_ST01__L_O_G" || !r.Start.Equal(start) {
			t.Fatalf("text record: %+v", r)
		}
		got += string(r.Text)
	}
	if got != text {
		t.Fatal("text lost")
	}
}

// handV2 builds a 512-byte 2.4 record header with encoding enc and copies data in at byte 64.
func handV2(t *testing.T, start time.Time, nsamp int, enc byte, bigEndian bool, data []byte) []byte {
	t.Helper()
	b, err := v2Header(NSLC{Network: "XX", Station: "STN01", Location: "00", Channel: "HHZ"}, start, nsamp, 100, 1, 0, enc, 512, 1)
	if err != nil {
		t.Fatal(err)
	}
	if !bigEndian {
		b[53] = 0
	}
	copy(b[64:], data)
	return b
}

func TestDecodeV2Steim1(t *testing.T) {
	want := []int32{100, 105, 95, 102, 402, -19598, 980402}
	frame := make([]byte, 64)
	put := func(k int, w uint32) { binary.BigEndian.PutUint32(frame[4*k:], w) }
	put(0, 1<<(2*12)|2<<(2*11)|3<<(2*10)) // words 3, 4, 5: 4x8, 2x16, 1x32 bits
	put(1, 100)
	put(2, 980402)
	d8, d16 := int8(-10), int16(-20000)
	put(3, 5<<16|uint32(uint8(d8))<<8|7)
	put(4, 300<<16|uint32(uint16(d16)))
	put(5, 1000000)
	for _, big := range []bool{true, false} {
		data := frame
		if !big {
			data = make([]byte, 64)
			for i := 0; i < 64; i += 4 {
				binary.LittleEndian.PutUint32(data[i:], binary.BigEndian.Uint32(frame[i:]))
			}
		}
		r, _, err := DecodeV2(handV2(t, time.Unix(0, 0), len(want), EncodingSteim1, big, data))
		if err != nil {
			t.Fatal(err)
		}
		if !equal(r.Samples, want) || r.Encoding != EncodingSteim1 {
			t.Fatalf("big-endian %v: %v", big, r.Samples)
		}
	}
	put(2, 980403)
	if _, _, err := DecodeV2(handV2(t, time.Unix(0, 0), len(want), EncodingSteim1, true, frame)); !errors.Is(err, ErrSteim) {
		t.Fatalf("a wrong Xn was accepted: %v", err)
	}
}

func TestDecodeV2Int16(t *testing.T) {
	want := []int32{-32768, 0, 1, 32767, -5}
	for _, big := range []bool{true, false} {
		data := make([]byte, 2*len(want))
		for i, v := range want {
			if big {
				binary.BigEndian.PutUint16(data[2*i:], uint16(v))
			} else {
				binary.LittleEndian.PutUint16(data[2*i:], uint16(v))
			}
		}
		r, _, err := DecodeV2(handV2(t, time.Unix(0, 0), len(want), EncodingInt16, big, data))
		if err != nil || !equal(r.Samples, want) {
			t.Fatalf("big-endian %v: %v %v", big, r, err)
		}
	}
}

func TestParseV2HeaderTimeCorrection(t *testing.T) {
	start := time.Date(2026, 5, 6, 7, 8, 9, 100000000, time.UTC)
	b := handV2(t, start, 0, EncodingSteim2, true, nil)
	corr := int32(-12345)
	binary.BigEndian.PutUint32(b[40:], uint32(corr))
	h, err := ParseV2Header(b)
	if err != nil || !h.Start.Equal(start.Add(-1234500*time.Microsecond)) {
		t.Fatalf("correction not applied: %s %v", h.Start, err)
	}
	b[36] |= 0x02 // already applied
	h, err = ParseV2Header(b)
	if err != nil || !h.Start.Equal(start) {
		t.Fatalf("correction applied twice: %s %v", h.Start, err)
	}
	if h.Seq != "000001" || h.Quality != 'D' || h.Network != "XX" || h.Location != "00" || h.RecordLength != 512 ||
		h.DataOffset != 64 || !h.BigEndian || h.SampleRate != 100 {
		t.Fatalf("header: %+v", h)
	}
}

func TestParseV2HeaderLittleEndian(t *testing.T) {
	start := time.Date(2026, 5, 6, 7, 8, 9, 123456000, time.UTC)
	recs, _, err := EncodeV2(&Record{SID: testSID, Start: start, SampleRate: 1.0 / 30, Samples: []int32{1, 2, 3}}, 512, 1)
	if err != nil {
		t.Fatal(err)
	}
	b := recs[0]
	for _, o := range []int{20, 22, 28, 30, 32, 34, 44, 46, 48, 50, 56, 58} {
		b[o], b[o+1] = b[o+1], b[o]
	}
	binary.LittleEndian.PutUint32(b[40:], binary.BigEndian.Uint32(b[40:]))
	r, _, err := DecodeV2(b)
	if err != nil || !r.Start.Equal(start) || r.SampleRate != 1.0/30 || !equal(r.Samples, []int32{1, 2, 3}) {
		t.Fatalf("%+v %v", r, err)
	}
}

func TestV2RateValue(t *testing.T) {
	for _, c := range []struct {
		f, m int16
		want float64
	}{{100, 1, 100}, {10, 10, 100}, {-10, 1, 0.1}, {250, -100, 2.5}, {1, -10, 0.1}, {-10, -10, 0.01}, {0, 1, 0}} {
		if got := v2RateValue(c.f, c.m); got != c.want {
			t.Errorf("%d %d: %v, want %v", c.f, c.m, got, c.want)
		}
	}
}

func TestDecodeV2Refuses(t *testing.T) {
	valid := func() []byte {
		recs, _, err := EncodeV2(&Record{SID: testSID, Start: time.Unix(0, 0), SampleRate: 100, Samples: []int32{1, 2, 3}}, 512, 1)
		if err != nil {
			t.Fatal(err)
		}
		return recs[0]
	}
	for name, c := range map[string]struct {
		mut  func([]byte) []byte
		want error
	}{
		"no blockette 1000":     {func(b []byte) []byte { binary.BigEndian.PutUint16(b[46:], 0); return b }, ErrInvalid},
		"data offset past end":  {func(b []byte) []byte { binary.BigEndian.PutUint16(b[44:], 600); return b }, ErrInvalid},
		"short buffer":          {func(b []byte) []byte { return b[:300] }, ErrShort},
		"shorter than a header": {func(b []byte) []byte { return b[:20] }, ErrShort},
		"unknown encoding":      {func(b []byte) []byte { b[52] = 4; return b }, ErrEncoding},
		"too many samples":      {func(b []byte) []byte { binary.BigEndian.PutUint16(b[30:], 5000); return b }, ErrInvalid},
		"two-character channel": {func(b []byte) []byte { b[17] = ' '; return b }, ErrInvalid},
		"blockette loop":        {func(b []byte) []byte { binary.BigEndian.PutUint16(b[50:], 48); return b }, ErrInvalid},
		"not miniSEED":          {func(b []byte) []byte { b[6] = 'X'; return b }, ErrInvalid},
	} {
		if _, _, err := DecodeV2(c.mut(valid())); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
}

func TestDecodeV2HostileInput(t *testing.T) {
	rng := rand.New(rand.NewPCG(7, 8))
	samples := make([]int32, 500)
	for i := 1; i < len(samples); i++ {
		samples[i] = samples[i-1] + rng.Int32N(201) - 100
	}
	recs, _, err := EncodeV2(&Record{SID: testSID, Start: time.Unix(1e9, 123456000), SampleRate: 100, Samples: samples}, 512, 1)
	if err != nil {
		t.Fatal(err)
	}
	valid := recs[0]
	for n := range valid {
		DecodeV2(valid[:n])
	}
	for range 20000 {
		b := append([]byte{}, valid...)
		for range 1 + rng.IntN(6) {
			b[rng.IntN(len(b))] = byte(rng.Uint32())
		}
		DecodeV2(b[:rng.IntN(len(b)+1)])
		DecodeV2(b)
	}
	for range 2000 {
		b := make([]byte, rng.IntN(1200))
		for i := range b {
			b[i] = byte(rng.Uint32())
		}
		DecodeV2(b)
	}
}

func FuzzDecodeV2(f *testing.F) {
	recs, _, _ := EncodeV2(&Record{SID: testSID, Start: time.Unix(1e9, 123456000), SampleRate: 100, Samples: []int32{1, 5, -3}}, 512, 1)
	f.Add(recs[0])
	f.Fuzz(func(t *testing.T, b []byte) { DecodeV2(b) })
}
