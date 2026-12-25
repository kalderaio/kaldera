package events

// The vocabulary's administration API:
//
//	GET    /v1/event-types/usage         events per type, for the settings page
//	GET    /v1/event-types/changes       the newest changes, who and when
//	POST   /v1/event-types               add a type
//	PUT    /v1/event-types/{code}        change everything but the code
//	PUT    /v1/event-types/order         {codes}: the display order
//	DELETE /v1/event-types/{code}        remove an unused type (409 when events use it)

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

// typeFail maps the vocabulary's errors, then the catalogue's.
func typeFail(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrTypeExists), errors.Is(err, ErrTypeInUse):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error()})
	case errors.Is(err, ErrTypeNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": err.Error()})
	default:
		fail(w, err)
	}
}

// typeInput is a type as the console sends it; active defaults to true for a new one.
type typeInput struct {
	Code        string `json:"code"`
	NameEN      string `json:"name_en"`
	NameID      string `json:"name_id"`
	Color       string `json:"color"`
	Observation string `json:"observation"`
	Sort        int    `json:"sort"`
	Active      *bool  `json:"active"`
}

func (in typeInput) toType() Type {
	active := in.Active == nil || *in.Active
	return Type{Code: in.Code, NameEN: in.NameEN, NameID: in.NameID, Color: in.Color, Observation: in.Observation, Sort: in.Sort, Active: active}
}

func (a *API) typeUsage(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permTypesList, resname.Platform); !ok {
		return
	}
	u, err := a.Store.TypeUsage(r.Context())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"counts": u})
}

func (a *API) typeChanges(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permTypesList, resname.Platform); !ok {
		return
	}
	limit, err := strconv.Atoi(r.URL.Query().Get("limit"))
	if err != nil || limit < 1 || limit > 500 {
		limit = 50
	}
	cs, err := a.Store.TypeChanges(r.Context(), limit)
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"changes": cs})
}

func (a *API) createType(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permTypesManage, resname.Platform)
	if !ok {
		return
	}
	var in typeInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	out, err := a.Store.CreateType(r.Context(), t.Subject, in.toType())
	if err != nil {
		typeFail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

func (a *API) updateType(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permTypesManage, resname.Platform)
	if !ok {
		return
	}
	var in typeInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	code := r.PathValue("code")
	if in.Code != "" && in.Code != code {
		fail(w, invalid("a type's code cannot change; add a new type and deactivate this one"))
		return
	}
	out, err := a.Store.UpdateType(r.Context(), t.Subject, code, in.toType())
	if err != nil {
		typeFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (a *API) reorderTypes(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permTypesManage, resname.Platform)
	if !ok {
		return
	}
	var in struct {
		Codes []string `json:"codes"`
	}
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	if len(in.Codes) == 0 {
		fail(w, invalid("codes is required"))
		return
	}
	ts, err := a.Store.ReorderTypes(r.Context(), t.Subject, in.Codes)
	if err != nil {
		typeFail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"types": ts})
}

func (a *API) deleteType(w http.ResponseWriter, r *http.Request) {
	t, ok := a.require(w, r, permTypesManage, resname.Platform)
	if !ok {
		return
	}
	if err := a.Store.DeleteType(r.Context(), t.Subject, r.PathValue("code")); err != nil {
		typeFail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
