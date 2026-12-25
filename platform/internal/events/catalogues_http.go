package events

import (
	"net/http"
	"slices"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

func (a *API) listCatalogues(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	ids, err := a.Store.Authz.ListObjectsToken(r.Context(), t, permCatalogueList)
	if err != nil {
		fail(w, err)
		return
	}
	cs, err := a.Store.Catalogues(r.Context(), r.URL.Query().Get("archived") == "true")
	if err != nil {
		fail(w, err)
		return
	}
	out := []Catalogue{}
	for _, c := range cs {
		if !slices.Contains(ids, c.ID) {
			continue
		}
		c, err := a.served(r.Context(), t, c)
		if err != nil {
			fail(w, err)
			return
		}
		out = append(out, c)
	}
	writeJSON(w, http.StatusOK, map[string]any{"catalogues": out})
}

func (a *API) createCatalogue(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permCatalogueCreate, resname.Platform)
	if !ok {
		return
	}
	var in CatalogueInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	if err := in.check(a.cfg().byID()); err != nil {
		fail(w, err)
		return
	}
	if in.Kind == "official" {
		fail(w, invalid("only the main catalogue is official; a new one is research, training or external"))
		return
	}
	owner := t.Principal
	if in.Owner != "" && "user:"+in.Owner != t.Principal {
		ri, err := a.can(r.Context(), t, resname.Platform, permCatalogueCreateOthers)
		if err != nil {
			fail(w, err)
			return
		}
		if !ri[permCatalogueCreateOthers] {
			fail(w, invalid("the creator owns a new catalogue; only an administrator names another owner"))
			return
		}
		owner = "user:" + in.Owner
	}
	c, err := a.Store.CreateCatalogue(r.Context(), in, t.Subject, owner)
	if err != nil {
		fail(w, err)
		return
	}
	if c, err = a.served(r.Context(), t, c); err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Location", "/v1/catalogues/"+c.ID)
	writeJSON(w, http.StatusCreated, c)
}

func (a *API) getCatalogue(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	c, _, err := a.permit(r.Context(), t, r.PathValue("id"), permCatalogueGet)
	if err == nil {
		c, err = a.served(r.Context(), t, c)
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (a *API) updateCatalogue(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in CatalogueInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	if err := in.check(a.cfg().byID()); err != nil {
		fail(w, err)
		return
	}
	if _, _, err := a.permit(r.Context(), t, r.PathValue("id"), permCatalogueUpdate); err != nil {
		fail(w, err)
		return
	}
	c, err := a.Store.UpdateCatalogue(r.Context(), r.PathValue("id"), in)
	if err == nil {
		c, err = a.served(r.Context(), t, c)
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (a *API) archiveCatalogue(w http.ResponseWriter, r *http.Request) { a.archive(w, r, true) }

func (a *API) restoreCatalogue(w http.ResponseWriter, r *http.Request) { a.archive(w, r, false) }

func (a *API) archive(w http.ResponseWriter, r *http.Request, archive bool) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	if _, _, err := a.permit(r.Context(), t, r.PathValue("id"), permCatalogueUpdate); err != nil {
		fail(w, err)
		return
	}
	c, err := a.Store.ArchiveCatalogue(r.Context(), r.PathValue("id"), archive)
	if err == nil {
		c, err = a.served(r.Context(), t, c)
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}

func (a *API) setMembers(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in struct {
		Members []Member `json:"members"`
	}
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	ms, err := checkMembers(in.Members, time.Now())
	if err != nil {
		fail(w, err)
		return
	}
	if _, _, err := a.permit(r.Context(), t, r.PathValue("id"), permCatalogueUpdate); err != nil {
		fail(w, err)
		return
	}
	c, err := a.Store.SetMembers(r.Context(), r.PathValue("id"), ms)
	if err == nil {
		c, err = a.served(r.Context(), t, c)
	}
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, c)
}
