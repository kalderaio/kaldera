package inventory

import (
	"math"
	"strings"
	"testing"
)

const scResp = `<?xml version="1.0" encoding="UTF-8"?>
<seiscomp xmlns="http://geofon.gfz-potsdam.de/ns/seiscomp3-schema/0.9" version="0.9"><Inventory>
<sensor publicID="S1" name="s" response="PAZ1"><manufacturer>Example Instruments</manufacturer><model>BB40</model><unit>M/S</unit></sensor>
<datalogger publicID="D1" name="dl24"><gain>400000</gain>
 <decimation sampleRateNumerator="100" sampleRateDenominator="1"><digitalFilterChain>FIR1 FIR2</digitalFilterChain></decimation>
 <decimation sampleRateNumerator="50" sampleRateDenominator="1"><digitalFilterChain>FIR1</digitalFilterChain></decimation>
</datalogger>
<responsePAZ publicID="PAZ1" name="bb40"><type>A</type><gain>1600</gain><gainFrequency>1</gainFrequency>
 <normalizationFactor>1</normalizationFactor><normalizationFrequency>1</normalizationFrequency>
 <zeros>(0,0) (0,0)</zeros><poles>(-0.149,0.149) (-0.149,-0.149) (-503,0)</poles></responsePAZ>
<responseFIR publicID="FIR1" name="f1"><gain>1</gain><decimationFactor>2</decimationFactor><delay>4</delay><correction>4</correction>
 <numberOfCoefficients>3</numberOfCoefficients><symmetry>C</symmetry><coefficients>0.1 0.2 0.2</coefficients></responseFIR>
<responseFIR publicID="FIR2" name="f2"><gain>1</gain><decimationFactor>5</decimationFactor><delay>0</delay><correction>0</correction>
 <numberOfCoefficients>2</numberOfCoefficients><symmetry>A</symmetry><coefficients>0.5 0.5</coefficients></responseFIR>
<network code="XX"><station code="ST01"><latitude>0</latitude><longitude>0</longitude><elevation>0</elevation>
 <sensorLocation code="00"><stream code="HHZ" datalogger="D1" sensor="S1"><start>2020-01-01T00:00:00Z</start>
  <sampleRateNumerator>100</sampleRateNumerator><sampleRateDenominator>1</sampleRateDenominator>
  <gain>640000000</gain><gainFrequency>1</gainFrequency><gainUnit>M/S</gainUnit></stream></sensorLocation></station></network>
</Inventory></seiscomp>`

func TestImportResponse(t *testing.T) {
	inv, err := ImportSeisComP(strings.NewReader(scResp), "test")
	if err != nil {
		t.Fatal(err)
	}
	if len(inv.Warnings) > 0 {
		t.Fatalf("warnings: %v", inv.Warnings)
	}
	r := inv.Networks[0].Stations[0].Streams[0].Response
	if r == nil || r.Sensitivity != 640000000 || r.InputUnits != "M/S" || len(r.Stages) != 4 {
		t.Fatalf("response %+v", r)
	}
	paz, logger, f1, f2 := r.Stages[0], r.Stages[1], r.Stages[2], r.Stages[3]
	if paz.Kind != StagePAZ || paz.Transfer != "LAPLACE (RADIANS/SECOND)" || len(paz.Poles) != 3 || paz.Poles[2] != [2]float64{-503, 0} ||
		paz.Gain != 1600 || paz.Decimation != nil || paz.InputUnits != "M/S" || paz.OutputUnits != "V" {
		t.Fatalf("sensor stage %+v", paz)
	}
	// 100 Hz out of FIR2 (factor 5) means 500 Hz into it; FIR1 (factor 2) takes 1000 Hz, which is the datalogger's rate.
	if logger.Kind != StageCoefficients || logger.Gain != 400000 || logger.Decimation.InputSampleRate != 1000 || logger.OutputUnits != "COUNTS" {
		t.Fatalf("datalogger stage %+v", logger)
	}
	if f1.Symmetry != "EVEN" || f1.Decimation.InputSampleRate != 1000 || f1.Decimation.Factor != 2 || math.Abs(f1.Decimation.Delay-0.004) > 1e-15 {
		t.Fatalf("FIR1 %+v %+v", f1, f1.Decimation)
	}
	if f2.Symmetry != "NONE" || f2.Decimation.InputSampleRate != 500 || f2.Decimation.Factor != 5 {
		t.Fatalf("FIR2 %+v %+v", f2, f2.Decimation)
	}
}

func TestImportResponseMissingStage(t *testing.T) {
	bad := strings.Replace(scResp, `<responseFIR publicID="FIR2"`, `<responseFIR publicID="OTHER"`, 1)
	inv, err := ImportSeisComP(strings.NewReader(bad), "test")
	if err != nil {
		t.Fatal(err)
	}
	r := inv.Networks[0].Stations[0].Streams[0].Response
	if len(inv.Warnings) != 1 || len(r.Stages) != 3 {
		t.Fatalf("a missing stage must stop the response with a warning: %d stages, warnings %v", len(r.Stages), inv.Warnings)
	}
}
