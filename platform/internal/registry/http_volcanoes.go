package registry

import (
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

type volcanoBody struct {
	ID             string  `json:"id"`
	Name           string  `json:"display_name"`
	Lon            float64 `json:"lon"`
	Lat            float64 `json:"lat"`
	ElevationM     float64 `json:"elevation_m"`
	GVPNumber      string  `json:"gvp_number"`
	Country        string  `json:"country"`
	Type           string  `json:"type"`
	Classification string  `json:"classification"`
}

func (a *API) createVolcano(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b volcanoBody
	if !decode(w, r, &b) || !a.allow(w, r, who, "registry.volcanoes.create", resname.Platform) {
		return
	}
	v, err := a.Store.CreateVolcano(who.Subject, VolcanoInput{ID: b.ID, Name: b.Name, Lon: b.Lon, Lat: b.Lat, ElevationM: b.ElevationM,
		GVPNumber: b.GVPNumber, Country: b.Country, Type: b.Type, Classification: classOr(b.Classification, wire.ClassPublic)})
	respond(w, http.StatusCreated, v, err)
}

type volcanoPatchBody struct {
	Name       *string  `json:"display_name"`
	Lon        *float64 `json:"lon"`
	Lat        *float64 `json:"lat"`
	ElevationM *float64 `json:"elevation_m"`
	GVPNumber  *string  `json:"gvp_number"`
	Country    *string  `json:"country"`
	Type       *string  `json:"type"`
}

func (a *API) updateVolcano(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b volcanoPatchBody
	if !decode(w, r, &b) || !a.allowOn(w, r, who, "registry.volcanoes.update", "volcano", r.PathValue("id")) {
		return
	}
	v, err := a.Store.UpdateVolcano(who.Subject, r.PathValue("id"), VolcanoPatch{Name: b.Name, Lon: b.Lon, Lat: b.Lat,
		ElevationM: b.ElevationM, GVPNumber: b.GVPNumber, Country: b.Country, Type: b.Type})
	respond(w, http.StatusOK, v, err)
}

type networkBody struct {
	Code           string   `json:"code"`
	Name           string   `json:"display_name"`
	VolcanoIDs     []string `json:"volcano_ids"`
	Classification string   `json:"classification"`
}

func (a *API) createNetwork(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b networkBody
	if !decode(w, r, &b) || !a.allow(w, r, who, "registry.networks.create", resname.Platform) {
		return
	}
	n, err := a.Store.CreateNetwork(who.Subject, NetworkInput{Code: b.Code, Name: b.Name, VolcanoIDs: b.VolcanoIDs,
		Classification: classOr(b.Classification, wire.ClassInternal)})
	respond(w, http.StatusCreated, n, err)
}

type networkPatchBody struct {
	Name       *string   `json:"display_name"`
	VolcanoIDs *[]string `json:"volcano_ids"`
}

func (a *API) updateNetwork(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b networkPatchBody
	if !decode(w, r, &b) || !a.allow(w, r, who, "registry.networks.update", resname.Platform) {
		return
	}
	n, err := a.Store.UpdateNetwork(who.Subject, r.PathValue("id"), NetworkPatch{Name: b.Name, VolcanoIDs: b.VolcanoIDs})
	respond(w, http.StatusOK, n, err)
}
