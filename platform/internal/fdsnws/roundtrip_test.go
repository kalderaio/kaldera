package fdsnws

import (
	"bytes"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// Export of an imported StationXML document is compared with a golden file (UPDATE_GOLDEN=1 rewrites it). The import
// normalises what the inventory does not model: Sender, Module, ModuleURI and Created are this server's; unit
// attributes, station counts and CreationDate are dropped; channel coordinates and restrictedStatus are the station's;
// times are written to the second; poles and zeros are renumbered from 0 across zeros then poles; numbers take
// Go's shortest form. A second import and export must then give the same bytes.
func TestStationXMLGolden(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("testdata", "observatory.xml"))
	if err != nil {
		t.Fatal(err)
	}
	created := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	export := func(doc []byte) []byte {
		t.Helper()
		inv, warnings, err := ImportStationXML(bytes.NewReader(doc), "")
		if err != nil {
			t.Fatal(err)
		}
		if len(warnings) > 0 {
			t.Fatalf("warnings: %v", warnings)
		}
		req, err := ParseGET("station", url.Values{"level": {"response"}}, created)
		if err != nil {
			t.Fatal(err)
		}
		out, err := StationXML(Select(inv, req.Selections, func(inventory.Station, inventory.Stream) bool { return true }),
			req.Level, inv.Source, created)
		if err != nil {
			t.Fatal(err)
		}
		return out
	}

	inv, _, err := ImportStationXML(bytes.NewReader(src), "")
	if err != nil {
		t.Fatal(err)
	}
	checkObservatory(t, inv)
	first := export(src)
	golden := filepath.Join("testdata", "observatory.golden.xml")
	if os.Getenv("UPDATE_GOLDEN") != "" {
		if err := os.WriteFile(golden, first, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first, want) {
		t.Errorf("export differs from %s (UPDATE_GOLDEN=1 to rewrite):\n%s", golden, firstDiff(first, want))
	}
	if second := export(first); !bytes.Equal(second, first) {
		t.Errorf("re-import and export changed the document:\n%s", firstDiff(second, first))
	}
	t.Run("xsd", func(t *testing.T) { validateXSD(t, first) })
}

// checkObservatory guards the golden file against a regeneration that silently loses a stage or field.
func checkObservatory(t *testing.T, inv *inventory.Inventory) {
	t.Helper()
	net := inv.Networks[0]
	if len(net.Comments) != 1 || len(net.Operators) != 1 || net.Operators[0].Contacts[0].Phones[0].Number != "555-0100" {
		t.Fatalf("network comments %+v operators %+v", net.Comments, net.Operators)
	}
	sta := net.Stations[0]
	if sta.Description == "" || sta.Site == nil || sta.Site.Country == "" || len(sta.Equipment) != 1 || len(sta.Operators) != 1 ||
		len(sta.Comments) != 1 || sta.Comments[0].End == nil || sta.Comments[0].Authors[0].Emails[0] == "" {
		t.Fatalf("station %+v", sta)
	}
	kinds := func(x inventory.Stream) []string {
		var out []string
		for _, st := range x.Response.Stages {
			out = append(out, st.Kind)
		}
		return out
	}
	hhz, hdf, lki := sta.Streams[0], sta.Streams[1], sta.Streams[2]
	if got := kinds(hhz); strings.Join(got, " ") != "paz coefficients fir coefficients fir fir" {
		t.Fatalf("HHZ stages %v", got)
	}
	if hhz.Response.Sensitivity != 301720000 || hhz.Response.Stages[3].Decimation.Factor != 4 ||
		len(hhz.Response.Stages[3].Numerators) != 7 || hhz.SensorEquipment == nil || len(hhz.SensorEquipment.CalibrationDates) != 2 ||
		len(hhz.Comments) != 1 || len(hhz.Types) != 2 {
		t.Fatalf("HHZ %+v", hhz)
	}
	if got := kinds(hdf); strings.Join(got, " ") != "paz gain coefficients coefficients" || len(hdf.Response.Stages[3].Denominators) != 2 ||
		hdf.PreAmplifier == nil {
		t.Fatalf("HDF stages %v %+v", got, hdf)
	}
	if got := kinds(lki); strings.Join(got, " ") != "polynomial coefficients" || lki.Response.Polynomial == nil ||
		len(lki.Response.Stages[0].Coefficients) != 3 || lki.Response.Stages[0].Approximation.MaximumError != 0.05 {
		t.Fatalf("LKI stages %v %+v", got, lki.Response)
	}
}

func firstDiff(got, want []byte) string {
	g, w := bytes.Split(got, []byte("\n")), bytes.Split(want, []byte("\n"))
	for i := 0; i < len(g) || i < len(w); i++ {
		var a, b []byte
		if i < len(g) {
			a = g[i]
		}
		if i < len(w) {
			b = w[i]
		}
		if !bytes.Equal(a, b) {
			return "line " + strconv.Itoa(i+1) + "\n got: " + string(a) + "\nwant: " + string(b)
		}
	}
	return ""
}

// validateXSD checks a document against the FDSN StationXML 1.2 schema with xmllint. The schema is not vendored:
// set STATIONXML_XSD to its path (or place it at testdata/fdsn-station-1.2.xsd).
func validateXSD(t *testing.T, doc []byte) {
	t.Helper()
	xsd := os.Getenv("STATIONXML_XSD")
	if xsd == "" {
		xsd = filepath.Join("testdata", "fdsn-station-1.2.xsd")
	}
	if _, err := os.Stat(xsd); err != nil {
		t.Skip("StationXML 1.2 schema not available (STATIONXML_XSD)")
	}
	lint, err := exec.LookPath("xmllint")
	if err != nil {
		t.Skip("xmllint not installed")
	}
	f := filepath.Join(t.TempDir(), "export.xml")
	if err := os.WriteFile(f, doc, 0o644); err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command(lint, "--noout", "--schema", xsd, f).CombinedOutput(); err != nil {
		t.Fatalf("export does not validate against %s: %v\n%s", xsd, err, out)
	}
}
