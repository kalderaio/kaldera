package inventory

import (
	"errors"
	"strings"
	"testing"
	"time"
)

const scxml = `<?xml version="1.0" encoding="UTF-8"?>
<seiscomp xmlns="http://geofon.gfz-potsdam.de/ns/seiscomp3-schema/0.9" version="0.9"><Inventory>
<sensor publicID="S1" name="s"><manufacturer>Example Instruments</manufacturer><model>BB40</model><unit>M/S</unit></sensor>
<datalogger publicID="D1" name="d"><description>DL24</description></datalogger>
<network code="XX"><start>1980-01-01T00:00:00.0000Z</start>
 <station code="ST01"><start>2011-01-01T00:00:00.0000Z</start><description>Test</description>
  <latitude>-7.5</latitude><longitude>100.4</longitude><elevation>1500</elevation><restricted>false</restricted>
  <sensorLocation code="00">
   <stream code="HHZ" datalogger="D1" sensor="S1"><start>2011-01-01T00:00:00.0000Z</start><end>2020-01-01T00:00:00.0000Z</end>
    <sampleRateNumerator>50</sampleRateNumerator><sampleRateDenominator>1</sampleRateDenominator>
    <azimuth>0</azimuth><dip>-90</dip><gain>456443000</gain><gainFrequency>1</gainFrequency><gainUnit>M/S</gainUnit></stream>
   <stream code="HHZ" datalogger="D1" sensor="S1"><start>2020-01-01T00:00:00.0000Z</start>
    <sampleRateNumerator>100</sampleRateNumerator><sampleRateDenominator>1</sampleRateDenominator>
    <azimuth>0</azimuth><dip>-90</dip></stream>
  </sensorLocation></station>
</network>
<network code="ZZ"><station code="EMPTY"><latitude>0</latitude><longitude>0</longitude><elevation>0</elevation></station></network>
</Inventory></seiscomp>`

func TestImportSeisComP(t *testing.T) {
	inv, err := ImportSeisComP(strings.NewReader(scxml), "test")
	if err != nil {
		t.Fatal(err)
	}
	if len(inv.Networks) != 1 || len(inv.Networks[0].Stations[0].Streams) != 2 {
		t.Fatalf("networks %+v", inv.Networks)
	}
	s := inv.Networks[0].Stations[0].Streams[0]
	if s.SID != "FDSN:XX_ST01_00_H_H_Z" || s.Sensor != "Example Instruments BB40" || s.Datalogger != "DL24" || s.Gain != 456443000 {
		t.Fatalf("stream %+v", s)
	}
	ix := NewIndex(inv)
	e, err := ix.Find("FDSN:XX_ST01_00_H_H_Z", time.Date(2015, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || e.SampleRate != 50 {
		t.Fatalf("2015 epoch %+v %v", e, err)
	}
	e, err = ix.Find("FDSN:XX_ST01_00_H_H_Z", time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || e.SampleRate != 100 {
		t.Fatalf("2026 epoch %+v %v", e, err)
	}
	if _, err := ix.Find("FDSN:XX_ST01_00_H_H_Z", time.Date(2000, 1, 1, 0, 0, 0, 0, time.UTC)); !errors.Is(err, ErrUnknownStream) {
		t.Fatalf("before first epoch: %v", err)
	}
	if _, err := ix.Find("FDSN:XX_NOPE_00_H_H_Z", time.Now()); !errors.Is(err, ErrUnknownStream) {
		t.Fatalf("unknown: %v", err)
	}
}

func TestOverlapRefused(t *testing.T) {
	bad := strings.Replace(scxml, "<end>2020-01-01T00:00:00.0000Z</end>", "<end>2021-01-01T00:00:00.0000Z</end>", 1)
	if _, err := ImportSeisComP(strings.NewReader(bad), "test"); err == nil {
		t.Fatal("overlapping epochs accepted")
	}
}
