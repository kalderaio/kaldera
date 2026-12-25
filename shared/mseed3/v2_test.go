package mseed3

import (
	"encoding/binary"
	"math/rand/v2"
	"strings"
	"testing"
	"time"
)

// decodeV2 is a minimal reader for the records EncodeV2 writes, used to check them in Go. ObsPy and libmseed read
// the same records in the end-to-end test.
func decodeV2(t *testing.T, b []byte) (string, time.Time, float64, []int32) {
	t.Helper()
	if len(b) != V2RecordLength || b[6] != 'D' || binary.BigEndian.Uint16(b[48:]) != 1000 {
		t.Fatalf("not a 2.4 record")
	}
	code := strings.TrimSpace(string(b[18:20])) + "." + strings.TrimSpace(string(b[8:13])) + "." +
		strings.TrimSpace(string(b[13:15])) + "." + string(b[15:18])
	start := time.Date(int(binary.BigEndian.Uint16(b[20:])), 1, 1, int(b[24]), int(b[25]), int(b[26]),
		int(binary.BigEndian.Uint16(b[28:]))*100000, time.UTC).AddDate(0, 0, int(binary.BigEndian.Uint16(b[22:]))-1)
	if b[39] == 2 {
		start = start.Add(time.Duration(int8(b[61])) * time.Microsecond)
	}
	n := int(binary.BigEndian.Uint16(b[30:]))
	f, m := float64(int16(binary.BigEndian.Uint16(b[32:]))), float64(int16(binary.BigEndian.Uint16(b[34:])))
	rate := f * m
	if f < 0 {
		rate = -1 / f
	}
	if m < 0 {
		rate = f / -m
	}
	var s []int32
	var err error
	switch b[52] {
	case EncodingSteim2:
		s, err = decodeSteim(b[64:], n, true)
	case EncodingInt32:
		for k := 0; k < n; k++ {
			s = append(s, int32(binary.BigEndian.Uint32(b[64+4*k:])))
		}
	}
	if err != nil {
		t.Fatal(err)
	}
	return code, start, rate, s
}

func TestEncodeV2RoundTrip(t *testing.T) {
	rng := rand.New(rand.NewPCG(3, 4))
	start := time.Date(2026, 11, 28, 1, 2, 3, 123456000, time.UTC)
	for _, scale := range []int32{5, 3000, 1 << 26} {
		s := make([]int32, 3000)
		for i := range s {
			if i > 0 {
				s[i] = s[i-1] + rng.Int32N(2*scale) - scale
			}
		}
		recs, next, err := EncodeV2(&Record{SID: "FDSN:XX_STN01_00_H_H_Z", Start: start, SampleRate: 100, Samples: s}, V2RecordLength, 7)
		if err != nil {
			t.Fatal(err)
		}
		if next != 7+len(recs) || string(recs[0][:6]) != "000007" {
			t.Fatalf("sequence numbers: next %d, first %q", next, recs[0][:6])
		}
		var got []int32
		for i, b := range recs {
			code, st, rate, samples := decodeV2(t, b)
			want := start.Add(SampleOffset(len(got), 100)).Truncate(time.Microsecond)
			if code != "XX.STN01.00.HHZ" || rate != 100 || !st.Equal(want) {
				t.Fatalf("scale %d record %d: %s %s rate %v, want start %s", scale, i, code, st, rate, want)
			}
			got = append(got, samples...)
		}
		if !equal(got, s) {
			t.Fatalf("scale %d: samples differ after conversion (%d records)", scale, len(recs))
		}
	}
}

func TestEncodeV2Rates(t *testing.T) {
	for rate, want := range map[float64][2]int16{100: {100, 1}, 1: {1, 1}, 1.0 / 60: {-60, 1}, 0.1: {-10, 1}, 2.5: {250, -100}} {
		f, m, err := v2Rate(rate)
		if err != nil || f != want[0] || m != want[1] {
			t.Errorf("rate %v: %d %d %v", rate, f, m, err)
		}
	}
	if f, _, _ := v2Rate(1.0 / 7); f != -7 {
		t.Error("1/7 Hz is a 7-second period")
	}
	if _, _, err := v2Rate(2.0 / 15); err == nil {
		t.Error("2/15 Hz was approximated instead of refused")
	}
}

func TestEncodeV2RefusesLongCodes(t *testing.T) {
	_, _, err := EncodeV2(&Record{SID: "FDSN:XX_LONGSTA_00_H_H_Z", Start: time.Unix(0, 0), SampleRate: 1, Samples: []int32{1}}, 512, 1)
	if err == nil {
		t.Fatal("a 7-character station became a 2.4 record")
	}
}

func TestEncodeV2Text(t *testing.T) {
	text := strings.Repeat("GPS locked. ", 100)
	recs, _, err := EncodeV2(&Record{SID: "FDSN:XX_ST01__L_O_G", Start: time.Unix(0, 0), Encoding: EncodingText, Text: []byte(text)}, 512, 1)
	if err != nil || len(recs) != 3 {
		t.Fatalf("%d records, %v", len(recs), err)
	}
	var got string
	for _, b := range recs {
		got += string(b[64 : 64+int(binary.BigEndian.Uint16(b[30:]))])
	}
	if got != text {
		t.Fatal("text lost")
	}
}
