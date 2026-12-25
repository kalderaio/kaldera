package registry

import (
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// gatewayParents names where a gateway is for authorization: its computer's place, or the platform.
func gatewayParents(d *wire.NetworkDocument, hostAssetID string) []string {
	if h := findAsset(d, hostAssetID); h != nil && h.SiteID != "" {
		return []string{existing(d, "site", h.SiteID)}
	}
	return []string{resname.Platform}
}

// allowGateway checks permission where the gateway is now; a gateway that does not exist needs it on the
// platform, and the store answers 404.
func (a *API) allowGateway(w http.ResponseWriter, r *http.Request, who auth.Token, permission string) (*wire.NetworkDocument, bool) {
	d, ok := a.doc(w)
	if !ok {
		return nil, false
	}
	host := ""
	if i := gatewayIndex(d, r.PathValue("id")); i >= 0 {
		host = d.Gateways[i].HostAssetID
	}
	return d, a.allow(w, r, who, permission, gatewayParents(d, host)...)
}

func (a *API) createGateway(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b wire.Gateway
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allow(w, r, who, "registry.gateways.create", gatewayParents(d, b.HostAssetID)...) {
		return
	}
	g, err := a.Store.CreateGateway(who.Subject, b)
	respond(w, http.StatusCreated, g, err)
}

type gatewayPatchBody struct {
	DisplayName *string   `json:"display_name"`
	HostAssetID *string   `json:"host_asset_id"`
	CanarySID   *string   `json:"canary_sid"`
	LinkIDs     *[]string `json:"link_ids"`
}

func (a *API) updateGateway(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b gatewayPatchBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.allowGateway(w, r, who, "registry.gateways.update")
	if !ok {
		return
	}
	if b.HostAssetID != nil && !a.allow(w, r, who, "registry.gateways.create", gatewayParents(d, *b.HostAssetID)...) {
		return
	}
	g, err := a.Store.UpdateGateway(who.Subject, r.PathValue("id"), GatewayPatch{
		DisplayName: b.DisplayName, HostAssetID: b.HostAssetID, CanarySID: b.CanarySID, LinkIDs: b.LinkIDs,
	})
	respond(w, http.StatusOK, g, err)
}

type gatewaySourceBody struct {
	Kind     string                `json:"kind"`
	Streams  []wire.GatewayStream  `json:"streams"`
	SeedLink *wire.GatewaySeedLink `json:"seedlink,omitempty"`
}

func (a *API) putGatewaySource(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b gatewaySourceBody
	if !decode(w, r, &b) {
		return
	}
	if _, ok := a.allowGateway(w, r, who, "registry.gateways.update"); !ok {
		return
	}
	g, err := a.Store.PutGatewaySource(who.Subject, r.PathValue("id"), wire.GatewaySource{ID: r.PathValue("source"), Kind: b.Kind, Streams: b.Streams, SeedLink: b.SeedLink})
	respond(w, http.StatusOK, g, err)
}

func (a *API) deleteGatewaySource(w http.ResponseWriter, r *http.Request, who auth.Token) {
	if _, ok := a.allowGateway(w, r, who, "registry.gateways.update"); !ok {
		return
	}
	g, err := a.Store.DeleteGatewaySource(who.Subject, r.PathValue("id"), r.PathValue("source"))
	respond(w, http.StatusOK, g, err)
}

func (a *API) deleteGateway(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) {
		return
	}
	if _, ok := a.allowGateway(w, r, who, "registry.gateways.delete"); !ok {
		return
	}
	if err := a.Store.DeleteGateway(who.Subject, r.PathValue("id"), b.Reason); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
