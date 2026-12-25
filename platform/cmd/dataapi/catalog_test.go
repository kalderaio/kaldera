package main

import (
	"encoding/json"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func TestReadCatalog(t *testing.T) {
	apps := readCatalog(authz.Apps.Services)
	if len(apps) < 10 {
		t.Fatalf("every service.yaml under services/ should be in the registry: %d apps", len(apps))
	}
	for i, a := range apps {
		if len(a.Permissions) == 0 || len(a.Inputs) == 0 || a.Source != "services/"+a.Name+"/service.yaml" {
			t.Errorf("%s: %+v", a.Source, a.Manifest)
		}
		if i > 0 && apps[i-1].Name >= a.Name {
			t.Errorf("not sorted: %s before %s", apps[i-1].Name, a.Name)
		}
	}
}

func TestReadCatalogShape(t *testing.T) {
	var spectral *app
	for _, a := range readCatalog(authz.Apps.Services) {
		if a.Name == "spectral" {
			spectral = &a
		}
	}
	if spectral == nil {
		t.Fatal("no spectral")
	}
	b, _ := json.Marshal(spectral)
	var got struct {
		Name        string                      `json:"name"`
		Layer       string                      `json:"layer"`
		Inputs      map[string][]map[string]any `json:"inputs"`
		Outputs     map[string][]map[string]any `json:"outputs"`
		Permissions []string                    `json:"permissions"`
		Freshness   string                      `json:"freshness"`
		Source      string                      `json:"source"`
	}
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got.Layer != "applications" || got.Freshness == "" || got.Source != "services/spectral/service.yaml" ||
		len(got.Permissions) == 0 || got.Inputs["streams"][0]["channel"] == nil || len(got.Outputs["streams"]) == 0 {
		t.Errorf("%s", b)
	}
}
