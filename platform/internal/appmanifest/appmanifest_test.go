package appmanifest

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestParseEveryManifest(t *testing.T) {
	paths, err := filepath.Glob("../../../services/*/service.yaml")
	if err != nil || len(paths) == 0 {
		t.Fatalf("no manifests: %v", err)
	}
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			t.Fatal(err)
		}
		m, err := Parse(b)
		if err != nil {
			t.Errorf("%s: %v", p, err)
			continue
		}
		if m.Owner == "" || m.Layer == "" || m.Language == "" || m.Entry == "" || m.Freshness == "" {
			t.Errorf("%s: owner, layer, language, entry and freshness are required: %+v", p, m)
		}
		if len(m.Inputs) == 0 {
			t.Errorf("%s: declares no inputs", p)
		}
		if _, err := json.Marshal(m); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
}

func TestParse(t *testing.T) {
	m, err := Parse([]byte(`
name: spectral
owner: analysts
layer: applications
inputs:
  streams: { channel: HHZ }
  registry: { network: true }
outputs:
  streams:
    - { location: SS, channel: "UX[0-F]" }
    - { location: FI, channel: UXZ }
permissions: []
freshness: 3m
`))
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Inputs["streams"]) != 1 || m.Inputs["streams"][0]["channel"] != "HHZ" || m.Inputs["registry"][0]["network"] != true {
		t.Errorf("inputs: %+v", m.Inputs)
	}
	if len(m.Outputs["streams"]) != 2 || m.Outputs["streams"][1]["location"] != "FI" {
		t.Errorf("outputs: %+v", m.Outputs)
	}
	if m.Permissions == nil || len(m.Permissions) != 0 {
		t.Errorf("permissions: %#v", m.Permissions)
	}

	m, err = Parse([]byte("name: x\npermissions: [a.b.c]\n"))
	if err != nil || m.Inputs == nil || m.Outputs == nil {
		t.Errorf("no ports: %+v %v", m, err)
	}
	for _, bad := range []string{
		"owner: x\npermissions: []\n",
		"name: x\n",
		"name: x\npermissions: []\ninputs: { streams: HHZ }\n",
		"name: x\npermissions: []\ninputs: [streams]\n",
	} {
		if _, err := Parse([]byte(bad)); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
}
