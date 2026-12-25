package waveform

import (
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

func index(t *testing.T) *inventory.Index {
	t.Helper()
	inv := &inventory.Inventory{Networks: []inventory.Network{{Code: "XX", Stations: []inventory.Station{{Code: "ST01",
		Streams: []inventory.Stream{
			{SID: "FDSN:XX_ST01_00_H_H_Z", Kind: inventory.KindWaveform, Location: "00", Channel: "HHZ", SampleRate: 100},
			{SID: "FDSN:XX_ST01__L_O_G", Kind: inventory.KindLog, Channel: "LOG"},
		}}}}}}
	if err := inv.Check(); err != nil {
		t.Fatal(err)
	}
	return inventory.NewIndex(inv)
}

func enc(t *testing.T, r *mseed3.Record) []byte {
	t.Helper()
	b, err := mseed3.Encode(r)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestValidate(t *testing.T) {
	now := time.Date(2026, 11, 27, 0, 0, 0, 0, time.UTC)
	ok := enc(t, &mseed3.Record{SID: "FDSN:XX_ST01_00_H_H_Z", Start: now.Add(-time.Minute), SampleRate: 100, Samples: []int32{1, 2}})
	log := enc(t, &mseed3.Record{SID: "FDSN:XX_ST01__L_O_G", Start: now, Encoding: mseed3.EncodingText, Text: []byte("GPS")})
	unknown := enc(t, &mseed3.Record{SID: "FDSN:XX_ST09_00_H_H_Z", Start: now, SampleRate: 100, Samples: []int32{1}})
	rate := enc(t, &mseed3.Record{SID: "FDSN:XX_ST01_00_H_H_Z", Start: now, SampleRate: 50, Samples: []int32{1}})
	future := enc(t, &mseed3.Record{SID: "FDSN:XX_ST01_00_H_H_Z", Start: now.Add(2 * time.Hour), SampleRate: 100, Samples: []int32{1}})
	logNotText := enc(t, &mseed3.Record{SID: "FDSN:XX_ST01__L_O_G", Start: now, SampleRate: 1, Samples: []int32{1}})

	var body []byte
	for _, b := range [][]byte{ok, log, unknown, rate, future, logNotText} {
		body = append(body, b...)
	}
	res, err := Validate(body, index(t), now)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Valid) != 2 || len(res.Invalid) != 4 {
		t.Fatalf("valid %d invalid %d: %+v", len(res.Valid), len(res.Invalid), res.Invalid)
	}
	reasons := ""
	for _, r := range res.Invalid {
		reasons += r.Reason + "\n"
	}
	for _, want := range []string{"unknown stream", "sample rate 50", "implausible", "not text"} {
		if !strings.Contains(reasons, want) {
			t.Errorf("no rejection mentioning %q in:\n%s", want, reasons)
		}
	}
	if _, err := Validate(append(body, 'x'), index(t), now); err == nil {
		t.Fatal("damaged body accepted")
	}
}
