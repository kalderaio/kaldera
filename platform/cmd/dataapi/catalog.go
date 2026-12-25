package main

import (
	"net/http"
	"sort"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/appmanifest"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// app is a tenant app's manifest, and where it is declared in the repository (services/<folder>/service.yaml).
type app struct {
	appmanifest.Manifest
	Source string `json:"source"`
}

// catalog lists the tenant apps compiled into this binary's app registry.
func (a *api) catalog(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.authz.Require(w, r, a.auth, "dataapi.apps.list", resname.Platform); !ok {
		return
	}
	writeJSON(w, map[string]any{"apps": readCatalog(authz.Apps.Services)})
}

// readCatalog returns the services' manifests, sorted by name.
func readCatalog(services map[string]authz.App) []app {
	apps := []app{}
	for _, s := range services {
		if s.Manifest != nil {
			apps = append(apps, app{Manifest: *s.Manifest, Source: s.Source})
		}
	}
	sort.Slice(apps, func(i, j int) bool { return apps[i].Name < apps[j].Name })
	return apps
}
