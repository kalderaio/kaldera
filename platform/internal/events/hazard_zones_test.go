package events

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

const hazardDoc = `{"title":" Zones ","source":"Survey","issued":"2024-05-01","zones":[
	{"name":"III","meaning":"Flows","color":"#C62828","areas":[[[[100,-7],[100.1,-7],[100.1,-7.1],[100,-7]]]]},
	{"name":"II","color":"#ef6c00","areas":[[[[100,-7],[100.2,-7],[100.2,-7.2],[100,-7]]]]}]}`

func TestValidateHazardZones(t *testing.T) {
	out, err := ValidateHazardZones("v1", json.RawMessage(hazardDoc))
	if err != nil {
		t.Fatal(err)
	}
	var m HazardMap
	if err := json.Unmarshal(out, &m); err != nil || m.Title != "Zones" || m.Zones[0].Color != "#c62828" || len(m.Zones) != 2 {
		t.Fatalf("%v %s", err, out)
	}
	for name, c := range map[string][2]string{
		"open outline":     {`[100.1,-7.1],[100,-7]]]]},`, `[100.1,-7.1],[100,-7.05]]]]},`},
		"projected":        {`[100.1,-7],[100.1,-7.1]`, `[438000,9160000],[100.1,-7.1]`},
		"height":           {`[100.1,-7],[100.1,-7.1]`, `[100.1,-7,900],[100.1,-7.1]`},
		"same name":        {`"name":"II"`, `"name":"iii"`},
		"colour":           {`#ef6c00`, `orange`},
		"no source":        {`"Survey"`, `" "`},
		"date":             {`2024-05-01`, `1 May 2024`},
		"in the future":    {`2024-05-01`, `2999-05-01`},
		"unknown field":    {`"source"`, `"radius_km":3,"source"`},
		"area left out":    {`,"areas":[[[[100,-7],[100.2,-7],[100.2,-7.2],[100,-7]]]]`, ``},
		"too many outline": {`[100.2,-7.2],`, strings.Repeat(`[100.2,-7.2],`, maxHazardPoints)},
	} {
		bad := strings.Replace(hazardDoc, c[0], c[1], 1)
		if bad == hazardDoc {
			t.Fatalf("%s: nothing changed", name)
		}
		if _, err := ValidateHazardZones("v1", json.RawMessage(bad)); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	if _, err := ValidateHazardZones("Not An Id", json.RawMessage(hazardDoc)); err == nil {
		t.Error("a bad scope was accepted")
	}
}

func TestHazardSeedFileValidates(t *testing.T) {
	s := settingsdoc.New(&settingsdoc.File{})
	if ok, err := s.SeedFile(context.Background(), "../../../deploy/local/config/hazard-zones.json", HazardZonesKind, ValidateHazardZones); err != nil || !ok {
		t.Fatal(ok, err)
	}
}

func TestHazardZonesAPI(t *testing.T) {
	e := setup(t)
	put := map[string]any{"version": 0, "doc": json.RawMessage(hazardDoc), "note": "first"}
	if code, _, b := e.do("PUT", "/v1/hazard-zones/v1", "viewer-00000000000", put); code != 403 {
		t.Fatalf("a viewer published a map: %d %s", code, b)
	}
	if code, _, b := e.do("PUT", "/v1/hazard-zones/v1", "admin-000000000000", put); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := e.do("PUT", "/v1/hazard-zones/v1", "admin-000000000000", put); code != 409 {
		t.Fatalf("a stale version was written: %d", code)
	}
	code, _, b := e.do("GET", "/v1/hazard-zones/v1", "admin-000000000000", nil)
	if code != 200 || !strings.Contains(string(b), `"version":1`) {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/v1/hazard-zones/v2", "admin-000000000000", nil); code != 404 {
		t.Fatalf("no map: %d", code)
	}
}
