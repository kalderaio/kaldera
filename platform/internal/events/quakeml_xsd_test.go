package events

// The QuakeML export against the official QuakeML 1.2 BED schema, and read back by the importer. The schema carries
// no licence, so it is not kept in the repository: QUAKEML_XSD names a copy, else it is downloaded once into the
// user's cache. Without xmllint or the schema, validation is skipped.

import (
	"bytes"
	"context"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const quakemlXSDURL = "https://quake.ethz.ch/quakeml/docs/xml?action=AttachFile&do=get&target=QuakeML-BED-1.2.xsd"

func quakemlXSD(t *testing.T) string {
	t.Helper()
	if p := os.Getenv("QUAKEML_XSD"); p != "" {
		return p
	}
	dir, err := os.UserCacheDir()
	if err != nil {
		t.Skip("no cache directory for the QuakeML schema")
	}
	p := filepath.Join(dir, "kaldera", "QuakeML-BED-1.2.xsd")
	if _, err := os.Stat(p); err == nil {
		return p
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, quakemlXSDURL, nil)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Skipf("QuakeML schema unavailable: %v", err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil || resp.StatusCode != 200 || !bytes.Contains(b, []byte(`targetNamespace="http://quakeml.org/xmlns/bed/1.2"`)) {
		t.Skipf("QuakeML schema unavailable: %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Skip(err)
	}
	if err := os.WriteFile(p, b, 0o644); err != nil {
		t.Skip(err)
	}
	return p
}

// validateQuakeML checks doc against the BED schema; the root element, in the quakeml namespace, gets a wrapper
// schema that imports it.
func validateQuakeML(t *testing.T, doc []byte) {
	t.Helper()
	xmllint, err := exec.LookPath("xmllint")
	if err != nil {
		t.Skip("xmllint not installed")
	}
	bed := quakemlXSD(t)
	dir := t.TempDir()
	wrapper := `<?xml version="1.0"?>
<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:bed="http://quakeml.org/xmlns/bed/1.2"
  targetNamespace="http://quakeml.org/xmlns/quakeml/1.2" elementFormDefault="qualified">
  <xs:import namespace="http://quakeml.org/xmlns/bed/1.2" schemaLocation="` + bed + `"/>
  <xs:element name="quakeml"><xs:complexType><xs:sequence>
    <xs:element ref="bed:eventParameters"/>
    <xs:any namespace="##other" processContents="lax" minOccurs="0" maxOccurs="unbounded"/>
  </xs:sequence><xs:anyAttribute namespace="##other" processContents="lax"/></xs:complexType></xs:element>
</xs:schema>`
	xsd := filepath.Join(dir, "quakeml.xsd")
	os.WriteFile(xsd, []byte(wrapper), 0o644)
	f := filepath.Join(dir, "doc.xml")
	os.WriteFile(f, doc, 0o644)
	out, err := exec.Command(xmllint, "--noout", "--schema", xsd, f).CombinedOutput()
	if err != nil {
		t.Fatalf("QuakeML does not validate:\n%s\n%s", out, doc)
	}
}

func fp(v float64) *float64 { return &v }

// fullEvent has everything the export writes: picks with polarities, two origins with arrivals and uncertainties,
// automatic and manual amplitudes with station magnitudes, magnitudes, a classification and its provenance.
func fullEvent() Event {
	at := time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC)
	created := at.Add(time.Minute)
	measured := at.Add(2 * time.Minute)
	ml := 1.9
	// The second origin also used an older S pick the event no longer links: it is exported for that origin.
	older := Pick{ID: "a1b2c3d4-0000-4000-8000-000000000004", SID: "FDSN:XX_LERE_00_H_H_Z", Phase: "S", Time: at.Add(2100 * time.Millisecond),
		Mode: "automatic", Author: "app:mlpicker", Method: "phasenet-instance-v1"}
	arrivals := []Arrival{{PickID: "a1b2c3d4-0000-4000-8000-000000000001", SID: "FDSN:XX_KAWA_00_H_H_Z", Phase: "P", ResidualS: 0.03, DistanceKm: 4.2, AzimuthDeg: 120, Weight: 1},
		{PickID: "a1b2c3d4-0000-4000-8000-000000000002", SID: "FDSN:XX_LERE_00_H_H_Z", Phase: "S", ResidualS: -0.1, DistanceKm: 6.8, AzimuthDeg: 250, Weight: 0.5},
		{PickID: "a1b2c3d4-0000-4000-8000-000000000009", SID: "FDSN:XX_GONE_00_H_H_Z", Phase: "P", ResidualS: 0, DistanceKm: 9, AzimuthDeg: 10, Weight: 1}}
	o1 := Origin{ID: "11111111-0000-4000-8000-000000000001", Preferred: true, Method: "manual-picker", Time: at.Add(-1500 * time.Millisecond), Latitude: -7.54, Longitude: 100.44,
		DepthKm: 2.5, DepthType: "from location", SemiMajorKm: fp(0.8), SemiMinorKm: fp(0.4), AzimuthDeg: fp(35),
		DepthUncertaintyKm: fp(1.1), TimeUncertaintyS: fp(0.05), RMSS: fp(0.07), AzimuthalGapDeg: fp(140), UsedPhaseCount: 2,
		UsedStationCount: 2, MinDistanceKm: fp(4.2), EarthModel: "layered-v2", EvaluationMode: "manual", EvaluationStatus: "reviewed",
		Author: "ana", CreatedAt: created, Arrivals: arrivals}
	o2 := o1
	o2.Arrivals = []Arrival{arrivals[0], {PickID: older.ID, SID: older.SID, Phase: "S", ResidualS: 0.2, DistanceKm: 6.8, AzimuthDeg: 250, Weight: 1, pick: &older}}
	o2.Preferred = false
	o2.ID, o2.Method, o2.EvaluationMode, o2.EvaluationStatus, o2.Author, o2.Latitude = "o222222222-0000-4000-8000-000000000002", "nonlinloc-v1", "automatic", "preliminary", "app:locator", -7.55
	return Event{ID: "2b5f6f0e-1111-4222-8333-944455556666", Catalogue: "main", Volcano: "volcano1", Time: at, DurationS: 20, Type: "VTB",
		Certainty: "known", EvaluationMode: "manual", EvaluationStatus: "reviewed", Note: "felt <in> the village & beyond",
		Method: "manual", Author: "ana", CreatedAt: created, UpdatedAt: measured, Version: 3, Magnitude: &ml, MagnitudeType: "ML",
		MagnitudeMethod: "ML-local-v1", EnergyJ: fp(1.2e8), EnergyMethod: "GR-1956", MeasuredAt: &measured,
		Picks: []Pick{
			{ID: "a1b2c3d4-0000-4000-8000-000000000001", SID: "FDSN:XX_KAWA_00_H_H_Z", Phase: "P", Time: at, UncertaintyS: fp(0.02), Polarity: "up", Onset: "impulsive", Mode: "manual", Author: "ana"},
			{ID: "a1b2c3d4-0000-4000-8000-000000000002", SID: "FDSN:XX_LERE_00_H_H_Z", Phase: "S", Time: at.Add(2 * time.Second), Probability: fp(0.71), Polarity: "uncertain", Mode: "automatic", Author: "app:mlpicker"},
			{ID: "a1b2c3d4-0000-4000-8000-000000000003", SID: "FDSN:XX_LERE_00_H_H_Z", Phase: "end", Time: at.Add(20 * time.Second), Mode: "manual", Author: "ana"}},
		Amplitudes: []Amplitude{
			{SID: "FDSN:XX_KAWA_00_H_H_Z", Type: "Amax", Value: 3.1, Unit: "um", Begin: at, End: at.Add(20 * time.Second), SNR: fp(40),
				Method: "disp-amax-v1", EvaluationMode: "automatic", MagnitudeType: "ML", StationMagnitude: fp(1.89)},
			{SID: "FDSN:XX_LERE_00_H_H_Z", Type: "AML", Value: 2.2e-6, Unit: "m", Begin: at, End: at.Add(5 * time.Second), PeriodS: fp(0.2),
				Method: "wood-anderson", EvaluationMode: "manual", MagnitudeType: "ML", StationMagnitude: fp(1.95), Excluded: true, Author: "ana"}},
		Origin: &o1, Origins: []Origin{o1, o2}, PreferredOriginID: o1.ID, MagnitudeOriginID: o1.ID,
		Magnitudes: []MagnitudeEntry{{Type: "ML", Value: 1.9, Method: "ML-local-v1", Uncertainty: fp(0.2), EvaluationMode: "manual", OriginID: o1.ID},
			{Type: "Md", Value: 1.7, Method: "duration-v1", StationCount: 3, OriginID: o1.ID},
			{Type: "Md", Value: 1.6, Method: "duration-v1", StationCount: 3, OriginID: o2.ID}},
		MomentTensors: []MomentTensor{testMomentTensor(o2.ID, created)}, PreferredMomentTensorID: "33333333-0000-4000-8000-000000000003",
		Classification: &Classification{SuggestedType: "VTB", Confidence: 0.82, Method: "rf", Model: "v4"},
		DerivedFrom:    &DerivedFrom{Catalogue: "research", Event: "abc", Version: 2},
		FocalMechanism: &FocalMechanism{NodalPlane1: NodalPlane{Strike: 120, Dip: 60, Rake: -90}, NodalPlane2: NodalPlane{Strike: 300, Dip: 30, Rake: -90},
			PAxis: &Axis{Trend: 30, Plunge: 75}, TAxis: &Axis{Trend: 210, Plunge: 15}, StationPolarityCount: 7, Misfit: 0.05,
			StationDistributionRatio: fp(0.6), PlaneUncertaintyDeg: fp(12), Quality: "B", Method: "first-motion-grid",
			OriginMethod: "nonlinloc-v1", EvaluationMode: "manual", Author: "ana", CreatedAt: measured},
	}
}

func testMomentTensor(origin string, at time.Time) MomentTensor {
	return MomentTensor{ID: "33333333-0000-4000-8000-000000000003", OriginID: origin,
		Tensor: Tensor{Mrr: -1.2, Mtt: 0.4, Mpp: 0.8, Mrt: 0.3, Mrp: -0.5, Mtp: 0.1}, Scale: 1e13, Units: "N·m",
		ScalarMomentNm: 1.35e13, Mw: 2.69, DoubleCouple: 0.7, CLVD: -0.2, ISO: 0.1,
		NodalPlane1: NodalPlane{Strike: 30, Dip: 60, Rake: -80}, NodalPlane2: NodalPlane{Strike: 191, Dip: 31, Rake: -107},
		PAxis: &PrincipalAxis{Trend: 250, Plunge: 72, Length: -1.4e13}, TAxis: &PrincipalAxis{Trend: 113, Plunge: 14, Length: 1.3e13},
		NAxis: &PrincipalAxis{Trend: 20, Plunge: 11, Length: 1e11}, VarianceReduction: 81.5, Misfit: 0.19,
		Stations: []MTStation{{SID: "FDSN:XX_KAWA_00_H_H_Z", Components: "ZRT", VarianceReduction: 85, DistanceKm: 4.2, AzimuthDeg: 120, Weight: 1},
			{SID: "FDSN:XX_LERE_00_H_H_Z", Components: "ZR", VarianceReduction: 77, DistanceKm: 6.8, AzimuthDeg: 250, Weight: 1}},
		BandHz: [2]float64{0.05, 0.5}, GreensFunctionModel: "volcano1-v2/wki-1", InversionType: "deviatoric",
		SourceTimeFunction: SourceTimeFunction{Type: "triangle", DurationS: 0.2}, Uncertainty: &MTUncertainty{Mw: fp(0.05), Components: []float64{0.1, 0.1, 0.1, 0.05, 0.05, 0.05}},
		RunID: "run-1", Method: "mt-wki-v1", EvaluationMode: "manual", EvaluationStatus: "preliminary", Author: "ana", CreatedAt: at}
}

func testVolcanoes() map[string]Volcano {
	v := Volcano{ID: "volcano1", DisplayName: "Volcano 1"}
	v.Magnitude.MLConstant = 2.4
	return map[string]Volcano{"volcano1": v}
}

func TestQuakeMLValidates(t *testing.T) {
	e := fullEvent()
	unlocated := fullEvent()
	unlocated.ID, unlocated.Origin, unlocated.Origins = "3c5f6f0e-1111-4222-8333-944455556666", nil, nil
	imported := fullEvent()
	imported.ID, imported.Source = "4d5f6f0e-1111-4222-8333-944455556666", &Source{Agency: "AGENCY", PublicID: "smi:agency.example/event/1",
		QuakeMLType: "induced or triggered event"}
	now := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	doc := QuakeML([]Event{e, unlocated, imported}, []Type{{Code: "VTB", NameEN: "Shallow volcano-tectonic"}}, testVolcanoes(),
		"volcano1", "obs.example", now, QuakeMLOptions{})
	s := string(doc)
	for _, want := range []string{
		`<origin publicID="smi:obs.example/origin/` + e.ID + `/` + e.Origins[0].ID + `">`,
		`<origin publicID="smi:obs.example/origin/` + e.ID + `/` + e.Origins[1].ID + `">`,
		`<preferredOriginID>smi:obs.example/origin/` + e.ID + `/` + e.Origins[0].ID + `</preferredOriginID>`,
		`<pick publicID="smi:obs.example/pick/a1b2c3d4-0000-4000-8000-000000000004">`,
		`<pickID>smi:obs.example/pick/a1b2c3d4-0000-4000-8000-000000000004</pickID>`,
		`<methodID>smi:obs.example/method/phasenet-instance-v1</methodID>`,
		`<originID>smi:obs.example/origin/` + e.ID + `/` + e.Origins[1].ID + `</originID>`,
		`<derivedOriginID>smi:obs.example/origin/` + e.ID + `/` + e.Origins[1].ID + `</derivedOriginID>`,
		`<Mrr><value>-1.2e+13</value><uncertainty>1e+12</uncertainty></Mrr>`, `<varianceReduction>81.5</varianceReduction>`,
		`<inversionType>zero trace</inversionType>`, `<clvd>-0.2</clvd>`, `<stationCount>2</stationCount>`,
		`<preferredFocalMechanismID>smi:obs.example/focalmechanism/` + e.ID + `/33333333-0000-4000-8000-000000000003</preferredFocalMechanismID>`,
		`<polarity>undecidable</polarity>`, `<polarity>positive</polarity>`,
		`<weight>0</weight>`, `<magnitudeHint>ML</magnitudeHint>`, `<period><value>0.2</value></period>`,
		`<agencyID>AGENCY</agencyID>`, `<type>induced or triggered event</type>`, `<version>3</version>`,
		`<associatedPhaseCount>2</associatedPhaseCount>`, `station ML 1.89`,
		`<focalMechanism publicID="smi:obs.example/focalmechanism/` + e.ID + `">`,
		`<triggeringOriginID>smi:obs.example/origin/` + e.ID + `/` + e.Origins[1].ID + `</triggeringOriginID>`,
		`<nodalPlane1><strike><value>120</value><uncertainty>12</uncertainty></strike>`, `<rake><value>-90</value>`,
		`<stationPolarityCount>7</stationPolarityCount>`, `<misfit>0.05</misfit>`, `quality B; P axis trend 30 plunge 75`,
	} {
		if !strings.Contains(s, want) {
			t.Errorf("missing %s", want)
		}
	}
	if strings.Contains(s, "XX_GONE") || strings.Contains(s, "XX.GONE") {
		t.Error("an arrival without a pick in the document is written")
	}
	validateQuakeML(t, doc)

	slim := QuakeML([]Event{e}, nil, testVolcanoes(), "fdsnws", "obs.example", now,
		QuakeMLOptions{PreferredOriginOnly: true, PreferredMagnitudeOnly: true, NoArrivals: true})
	if n := strings.Count(string(slim), "<origin "); n != 1 || strings.Contains(string(slim), "<pick ") ||
		strings.Contains(string(slim), "<arrival ") || strings.Count(string(slim), "<magnitude ") != 1 {
		t.Errorf("options not applied: %d origins\n%s", n, slim)
	}
	validateQuakeML(t, slim)
}

// TestQuakeMLRoundTrip reads an export back as an external catalogue's event.
func TestQuakeMLRoundTrip(t *testing.T) {
	e := fullEvent()
	doc := QuakeML([]Event{e}, nil, testVolcanoes(), "volcano1", "obs.example", time.Now(), QuakeMLOptions{})
	if !isQuakeML(doc) {
		t.Fatal("not recognised as QuakeML")
	}
	qevs, err := parseQuakeML(bytes.NewReader(doc))
	if err != nil || len(qevs) != 1 {
		t.Fatalf("%v %d", err, len(qevs))
	}
	got, err := qevs[0].toEvent("volcano1", "TECT", "OBS")
	if err != nil {
		t.Fatal(err)
	}
	o := got.Origin
	if got.Source.PublicID != "smi:obs.example/event/"+e.ID || got.Source.Agency != "obs.example" || got.Source.QuakeMLType != "earthquake" ||
		got.Type != "TECT" || !got.Time.Equal(e.Origin.Time) || o.Latitude != -7.54 || o.DepthKm != 2.5 || *o.SemiMajorKm != 0.8 ||
		*o.DepthUncertaintyKm != 1.1 || o.UsedPhaseCount != 2 || o.EvaluationMode != "manual" || got.EvaluationStatus != "reviewed" {
		t.Fatalf("origin: %+v %+v", got, o)
	}
	if len(got.Origins) != 2 || got.PreferredOriginID != o.ID || len(got.Origins[1].Arrivals) != 2 || len(got.extraPicks) != 1 ||
		got.Origins[1].Arrivals[1].PickID != got.extraPicks[0].ID {
		t.Fatalf("origin history: %+v %+v", got.Origins, got.extraPicks)
	}
	if len(got.MomentTensors) != 1 {
		t.Fatalf("moment tensors: %+v", got.MomentTensors)
	}
	mt := got.MomentTensors[0]
	if mt.OriginID != got.Origins[1].ID || mt.InversionType != "deviatoric" || math.Abs(mt.Tensor.Mrr*mt.Scale+1.2e13) > 1e7 ||
		mt.CLVD != -0.2 || mt.Mw < 2.6 || mt.Mw > 2.8 || mt.BandHz[0] != 0.05 || mt.NodalPlane1.Strike != 30 || mt.SourceTimeFunction.Type != "triangle" {
		t.Fatalf("moment tensor: %+v", mt)
	}
	if got.FocalMechanism == nil || got.FocalMechanism.StationPolarityCount != 7 || got.FocalMechanism.OriginMethod != "external-obs.example" {
		t.Fatalf("polarity mechanism: %+v", got.FocalMechanism)
	}
	if got.Magnitudes[0].OriginID != o.ID || got.Magnitudes[2].OriginID != got.Origins[1].ID {
		t.Fatalf("magnitudes on origins: %+v", got.Magnitudes)
	}
	if len(got.Picks) != 2 || got.Picks[0].Polarity != "up" || got.Picks[1].Polarity != "uncertain" || len(o.Arrivals) != 2 ||
		o.Arrivals[1].Weight != 0.5 || o.Arrivals[0].DistanceKm < 4.19 || o.Arrivals[0].DistanceKm > 4.21 {
		t.Fatalf("picks and arrivals: %+v %+v", got.Picks, o.Arrivals)
	}
	if *got.Magnitude != 1.9 || got.MagnitudeType != "ML" || len(got.Magnitudes) != 3 || got.Magnitudes[1].Type != "Md" ||
		*got.Magnitudes[0].Uncertainty != 0.2 {
		t.Fatalf("magnitudes: %+v", got.Magnitudes)
	}
}

func TestQuakeMLImportProblems(t *testing.T) {
	doc := `<?xml version="1.0"?><q:quakeml xmlns:q="http://quakeml.org/xmlns/quakeml/1.2" xmlns="http://quakeml.org/xmlns/bed/1.2">
	<eventParameters publicID="smi:a.example/ep">
	<event publicID="smi:a.example/event/no-origin"><type>earthquake</type></event>
	<event publicID="smi:a.example/event/2"><preferredOriginID>smi:a.example/origin/2b</preferredOriginID>
	  <origin publicID="smi:a.example/origin/2a"><time><value>2026-11-01T00:00:00Z</value></time><latitude><value>1</value></latitude><longitude><value>2</value></longitude></origin>
	  <origin publicID="smi:a.example/origin/2b"><time><value>2026-11-01T00:00:01.5</value></time><latitude><value>-7.9</value></latitude><longitude><value>100.1</value></longitude><depth><value>12000</value></depth><evaluationMode>automatic</evaluationMode></origin>
	  <magnitude publicID="smi:a.example/mag/1"><mag><value>4.1</value></mag><type>mb_Lg</type></magnitude>
	  <magnitude publicID="smi:a.example/mag/2"><mag><value>4.4</value></mag><type>Mw</type></magnitude>
	  <preferredMagnitudeID>smi:a.example/mag/2</preferredMagnitudeID>
	</event></eventParameters></q:quakeml>`
	qevs, err := parseQuakeML(strings.NewReader(doc))
	if err != nil || len(qevs) != 2 {
		t.Fatal(err)
	}
	if _, err := qevs[0].toEvent("volcano1", "TECT", "A"); err == nil {
		t.Error("an event without an origin is imported")
	}
	e, err := qevs[1].toEvent("volcano1", "TECT", "A")
	if err != nil {
		t.Fatal(err)
	}
	if e.Origin.Latitude != -7.9 || e.Origin.DepthKm != 12 || e.EvaluationMode != "automatic" || e.Time.Nanosecond() != 5e8 ||
		*e.Magnitude != 4.4 || e.MagnitudeType != "Mw" || e.Source.Agency != "A" || e.Origin.Method != "external-a" {
		t.Fatalf("%+v %+v", e, e.Origin)
	}
	if _, err := parseQuakeML(strings.NewReader("<q:quakeml><eventParameters><event publicID='x'><origin><latitude><value>north</value></latitude></origin></event></eventParameters></q:quakeml>")); err == nil {
		t.Error("a bad number is accepted")
	}
	if isQuakeML([]byte(`<FDSNStationXML/>`)) {
		t.Error("StationXML taken for QuakeML")
	}
}
