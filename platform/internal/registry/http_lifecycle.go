package registry

import (
	"bytes"
	"encoding/json"
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

func (a *API) retireSite(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) || !a.allowOn(w, r, who, "registry.sites.update", "site", r.PathValue("id")) {
		return
	}
	site, err := a.Store.RetireSite(who.Subject, r.PathValue("id"), b.Reason)
	respond(w, http.StatusOK, site, err)
}

func (a *API) restoreSite(w http.ResponseWriter, r *http.Request, who auth.Token) {
	if !a.allowOn(w, r, who, "registry.sites.update", "site", r.PathValue("id")) {
		return
	}
	site, err := a.Store.RestoreSite(who.Subject, r.PathValue("id"))
	respond(w, http.StatusOK, site, err)
}

func (a *API) deleteSite(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) || !a.allowOn(w, r, who, "registry.sites.delete", "site", r.PathValue("id")) {
		return
	}
	if err := a.Store.DeleteSite(who.Subject, r.PathValue("id"), b.Reason); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type linkBody struct {
	Kind       string          `json:"kind"`
	FromSiteID string          `json:"from_site_id"`
	ToSiteID   string          `json:"to_site_id"`
	Probe      *wire.LinkProbe `json:"probe"`
}

func (a *API) createLink(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b linkBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allow(w, r, who, "registry.links.create", linkParents(d, b.FromSiteID, b.ToSiteID)...) {
		return
	}
	l, err := a.Store.CreateLink(who.Subject, LinkInput{Kind: b.Kind, FromSiteID: b.FromSiteID, ToSiteID: b.ToSiteID, Probe: b.Probe})
	respond(w, http.StatusCreated, l, err)
}

// linkPatchBody keeps the probe raw, so a missing probe (leave it) differs from "probe": null (remove it).
type linkPatchBody struct {
	Kind       *string         `json:"kind"`
	FromSiteID *string         `json:"from_site_id"`
	ToSiteID   *string         `json:"to_site_id"`
	Probe      json.RawMessage `json:"probe"`
}

func (a *API) updateLink(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b linkPatchBody
	if !decode(w, r, &b) || !a.allowOn(w, r, who, "registry.links.update", "link", r.PathValue("id")) {
		return
	}
	if b.FromSiteID != nil || b.ToSiteID != nil {
		d, ok := a.doc(w)
		if !ok {
			return
		}
		if i := linkIndex(d, r.PathValue("id")); i >= 0 {
			from, to := d.Links[i].FromSiteID, d.Links[i].ToSiteID
			if b.FromSiteID != nil {
				from = *b.FromSiteID
			}
			if b.ToSiteID != nil {
				to = *b.ToSiteID
			}
			if !a.allow(w, r, who, "registry.links.create", linkParents(d, from, to)...) {
				return
			}
		}
	}
	p := LinkPatch{Kind: b.Kind, FromSiteID: b.FromSiteID, ToSiteID: b.ToSiteID}
	if len(b.Probe) > 0 {
		if bytes.Equal(bytes.TrimSpace(b.Probe), []byte("null")) {
			p.ClearProbe = true
		} else {
			var probe wire.LinkProbe
			if err := json.Unmarshal(b.Probe, &probe); err != nil {
				writeErr(w, http.StatusBadRequest, "probe must be an object with target and snmp")
				return
			}
			p.Probe = &probe
			p.ClearProbe = cleanProbe(&probe) == nil
		}
	}
	l, err := a.Store.UpdateLink(who.Subject, r.PathValue("id"), p)
	respond(w, http.StatusOK, l, err)
}

func (a *API) removeLink(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) || !a.allowOn(w, r, who, "registry.links.delete", "link", r.PathValue("id")) {
		return
	}
	if err := a.Store.RemoveLink(who.Subject, r.PathValue("id"), b.Reason); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
