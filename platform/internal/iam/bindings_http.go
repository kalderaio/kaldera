package iam

import (
	"net/http"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

func (s *Service) bindingRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/bindings", s.manager(s.getBindings))
	mux.HandleFunc("PUT /v1/bindings", s.fresh(s.manager(s.putBindings)))
	mux.HandleFunc("DELETE /v1/bindings", s.fresh(s.manager(s.deleteBindings)))
	mux.HandleFunc("GET /v1/check", s.manager(s.check))
	mux.HandleFunc("GET /v1/presets", s.manager(s.presets))
	mux.HandleFunc("POST /v1/presets/{id}/apply", s.fresh(s.manager(s.applyPreset)))
}

// manager passes sign-in and service tokens; each handler checks what the request needs.
func (s *Service) manager(next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, ok := s.caller(w, r)
		if !ok {
			return
		}
		if c.Kind != signedtoken.KindUser && c.Kind != signedtoken.KindService {
			writeError(w, http.StatusForbidden, "IAM is managed with a sign-in or service token")
			return
		}
		next(w, r, auth.PrincipalOf(c.Kind, c.Subject))
	}
}

// allowedOn writes 403 or 503 and returns false unless actor holds permission on resource.
func (s *Service) allowedOn(w http.ResponseWriter, r *http.Request, actor, permission, resource string) bool {
	ok, err := s.authz.Check(r.Context(), actor, permission, resource)
	if err != nil && !ok {
		writeResult(w, 0, nil, invalidOrDown(err), "")
		return false
	}
	if !ok {
		writeError(w, http.StatusForbidden, permission+" required on "+resource)
		return false
	}
	return true
}

// GET /v1/bindings?resource=<full name>: who has access, from where. ?principal=…: what a principal holds; others'
// need iam.users.list.
func (s *Service) getBindings(w http.ResponseWriter, r *http.Request, actor string) {
	q := r.URL.Query()
	if res := q.Get("resource"); res != "" {
		if !s.allowedOn(w, r, actor, "iam.bindings.list", res) {
			return
		}
		grants, err := s.Access(r.Context(), res)
		writeResult(w, http.StatusOK, map[string]any{"resource": res, "grants": grants}, err, "")
		return
	}
	p := q.Get("principal")
	if p == "" {
		writeError(w, http.StatusBadRequest, "give ?resource=<full name> or ?principal=<principal>")
		return
	}
	if p != actor && !s.allowedOn(w, r, actor, "iam.users.list", platformName) {
		return
	}
	bs, err := s.BindingsOf(r.Context(), p)
	writeResult(w, http.StatusOK, map[string]any{"principal": p, "bindings": bs}, err, "")
}

type bindingsReq struct {
	Bindings []Binding `json:"bindings"`
}

func (s *Service) putBindings(w http.ResponseWriter, r *http.Request, actor string) {
	var req bindingsReq
	if !decode(w, r, &req) {
		return
	}
	err := s.ChangeBindings(r.Context(), actor, req.Bindings, nil)
	writeResult(w, http.StatusOK, req, err, "")
}

func (s *Service) deleteBindings(w http.ResponseWriter, r *http.Request, actor string) {
	var req bindingsReq
	if !decode(w, r, &req) {
		return
	}
	if err := s.ChangeBindings(r.Context(), actor, nil, req.Bindings); err != nil {
		writeResult(w, 0, nil, err, "")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// GET /v1/check?principal&permission&resource: "Can X do Y on Z?" Only platform owners may ask about others.
func (s *Service) check(w http.ResponseWriter, r *http.Request, actor string) {
	q := r.URL.Query()
	p, perm, res := q.Get("principal"), q.Get("permission"), q.Get("resource")
	if p == "" {
		p = actor
	}
	if perm == "" || res == "" {
		writeError(w, http.StatusBadRequest, "give ?permission=…&resource=…, and ?principal=… to ask about someone else")
		return
	}
	if p != actor && !s.allowedOn(w, r, actor, "iam.checks.other", platformName) {
		return
	}
	user, err := fgaUser(p)
	if err != nil {
		writeResult(w, 0, nil, err, "")
		return
	}
	query, err := s.authz.Query(user, perm, res)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ok, err := s.authz.Check(r.Context(), user, perm, res)
	if err != nil {
		writeResult(w, 0, nil, invalidOrDown(err), "")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"principal": p, "permission": perm, "resource": res,
		"relation": query.Relation, "object": query.Object, "allowed": ok})
}

func (s *Service) presets(w http.ResponseWriter, _ *http.Request, _ string) {
	writeJSON(w, http.StatusOK, map[string]any{"presets": Presets})
}

type applyPresetReq struct {
	Principal  string              `json:"principal"`
	Resources  map[string][]string `json:"resources"`
	ValidUntil *time.Time          `json:"valid_until"`
}

// POST /v1/presets/{id}/apply: grants the preset's bindings to principal in one request.
func (s *Service) applyPreset(w http.ResponseWriter, r *http.Request, actor string) {
	var req applyPresetReq
	if !decode(w, r, &req) {
		return
	}
	bs, err := ExpandPreset(r.PathValue("id"), req.Principal, req.Resources, req.ValidUntil)
	if err == nil {
		err = s.ChangeBindings(r.Context(), actor, bs, nil)
	}
	writeResult(w, http.StatusOK, map[string]any{"bindings": bs}, err, "no such preset")
}
