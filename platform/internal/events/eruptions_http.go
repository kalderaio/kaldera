package events

import (
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// The eruption API.

func (a *API) mountEruptions(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/eruptions", a.listEruptions)
	mux.HandleFunc("POST /v1/eruptions", a.declareEruption)
	mux.HandleFunc("PUT /v1/eruptions/{id}", a.updateEruption)
	mux.HandleFunc("POST /v1/eruptions/{id}/withdraw", a.withdrawEruption)
	mux.HandleFunc("GET /v1/eruption-notes", a.listNotes)
	mux.HandleFunc("POST /v1/eruption-notes", a.addNote)
	mux.HandleFunc("POST /v1/eruption-proposals/{alert}/dismiss", a.dismissProposal)
}

// person checks a permission and that a person asks: a service, or an app acting for someone, may not write the
// eruption record whatever its role.
func (a *API) person(w http.ResponseWriter, r *http.Request, perm string) (auth.Token, bool) {
	t, ok := a.require(w, r, perm, mainName)
	if !ok {
		return t, false
	}
	if !strings.HasPrefix(t.Principal, "user:") || t.Actor != "" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "only a person can write the eruption record"})
		return t, false
	}
	return t, true
}

func (a *API) listEruptions(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permEruptionsRead, mainName); !ok {
		return
	}
	q := r.URL.Query()
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	limit := 20
	if s := q.Get("limit"); s != "" {
		if limit, err = strconv.Atoi(s); err != nil || limit < 1 || limit > 200 {
			fail(w, invalid("limit must be 1 to 200"))
			return
		}
	}
	es, err := a.Store.Eruptions(r.Context(), v.ID, limit)
	if err != nil {
		fail(w, err)
		return
	}
	cur, err := a.Store.CurrentEruption(r.Context(), v.ID)
	if err != nil {
		fail(w, err)
		return
	}
	ps, err := a.Store.EruptionProposals(r.Context(), v.ID, time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"current": cur, "eruptions": es, "proposals": ps})
}

func (a *API) declareEruption(w http.ResponseWriter, r *http.Request) {
	t, ok := a.person(w, r, permEruptionsDeclare)
	if !ok {
		return
	}
	var in struct {
		Volcano string `json:"volcano"`
		AlertID string `json:"alert_id"`
		EruptionInput
	}
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(in.Volcano)
	if err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.DeclareEruption(r.Context(), v.ID, in.EruptionInput, in.AlertID, t.Subject, time.Now().UTC())
	a.writeEruption(w, http.StatusCreated, e, err)
}

func (a *API) updateEruption(w http.ResponseWriter, r *http.Request) {
	t, ok := a.person(w, r, permEruptionsDeclare)
	if !ok {
		return
	}
	ver, err := ifMatch(r)
	if err != nil {
		fail(w, err)
		return
	}
	var in EruptionInput
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.UpdateEruption(r.Context(), r.PathValue("id"), ver, in, t.Subject, time.Now().UTC())
	a.writeEruption(w, http.StatusOK, e, err)
}

func (a *API) withdrawEruption(w http.ResponseWriter, r *http.Request) {
	t, ok := a.person(w, r, permEruptionsDeclare)
	if !ok {
		return
	}
	ver, err := ifMatch(r)
	if err != nil {
		fail(w, err)
		return
	}
	var in struct {
		Reason string `json:"reason"`
	}
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	e, err := a.Store.WithdrawEruption(r.Context(), r.PathValue("id"), ver, in.Reason, t.Subject)
	a.writeEruption(w, http.StatusOK, e, err)
}

func (a *API) dismissProposal(w http.ResponseWriter, r *http.Request) {
	t, ok := a.person(w, r, permEruptionsDeclare)
	if !ok {
		return
	}
	if err := a.Store.DismissProposal(r.Context(), r.PathValue("alert"), t.Subject); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) writeEruption(w http.ResponseWriter, code int, e Eruption, err error) {
	if err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("ETag", etag(e.Version))
	writeJSON(w, code, e)
}
