package iam

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

type appView struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Kind        string   `json:"kind"`
	Enabled     bool     `json:"enabled"`
	Permissions []string `json:"permissions"`
	// Set for external apps only.
	Manifest     json.RawMessage `json:"manifest,omitempty"`
	Version      string          `json:"version,omitempty"`
	RegisteredBy string          `json:"registered_by,omitempty"`
	RegisteredAt *time.Time      `json:"registered_at,omitempty"`
	ApprovedBy   string          `json:"approved_by,omitempty"`
	ApprovedAt   *time.Time      `json:"approved_at,omitempty"`
	UpdatedAt    *time.Time      `json:"updated_at,omitempty"`
}

const (
	kindFirstParty = "first_party"
	kindExternal   = "external"
)

func (s *Service) firstPartyView(id string) (appView, bool) {
	perms, ok := s.authz.FirstPartyApp(id)
	if !ok {
		return appView{}, false
	}
	return appView{ID: id, Name: appName(id), Kind: kindFirstParty, Enabled: true, Permissions: perms}, true
}

func externalView(a ExternalApp) appView {
	perms := a.Permissions
	if perms == nil {
		perms = []string{}
	}
	return appView{ID: a.ID, Name: appName(a.ID), Kind: kindExternal, Enabled: a.Enabled, Permissions: perms,
		Manifest: a.Manifest, Version: a.Version, RegisteredBy: a.RegisteredBy, RegisteredAt: &a.RegisteredAt,
		ApprovedBy: a.ApprovedBy, ApprovedAt: &a.ApprovedAt, UpdatedAt: &a.UpdatedAt}
}

// listApps serves the first-party apps compiled in and the external apps registered here, to anyone signed in:
// what a token exchanged for each can be used for. ?kind=first_party or external keeps one kind; every service
// polls the external ones.
func (s *Service) listApps(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.caller(w, r); !ok {
		return
	}
	kind := r.URL.Query().Get("kind")
	if kind != "" && kind != kindFirstParty && kind != kindExternal {
		writeError(w, http.StatusBadRequest, "kind is first_party or external")
		return
	}
	out := []appView{}
	if kind != kindExternal {
		for _, id := range s.authz.FirstPartyApps() {
			v, _ := s.firstPartyView(id)
			out = append(out, v)
		}
	}
	if kind != kindFirstParty {
		ext, err := s.ListExternalApps(r.Context())
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "could not read the apps")
			return
		}
		for _, a := range ext {
			out = append(out, externalView(a))
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"apps": out})
}

func (s *Service) getApp(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.caller(w, r); !ok {
		return
	}
	id := authz.AppID(r.PathValue("id"))
	if v, ok := s.firstPartyView(id); ok {
		writeJSON(w, http.StatusOK, v)
		return
	}
	a, err := s.ExternalApp(r.Context(), id)
	if err != nil {
		writeResult(w, 0, nil, err, "no such app")
		return
	}
	writeJSON(w, http.StatusOK, externalView(a))
}

// appReq is a manifest as the publisher wrote it and the permissions the administrator approved, which must be
// exactly those it declares.
type appReq struct {
	Manifest            json.RawMessage `json:"manifest"`
	ApprovedPermissions []string        `json:"approved_permissions"`
}

func (s *Service) writeApp(w http.ResponseWriter, status int, a ExternalApp, err error) {
	switch {
	case errors.Is(err, ErrAppExists), errors.Is(err, errSameVersion):
		writeError(w, http.StatusConflict, err.Error())
	case err != nil:
		writeResult(w, 0, nil, err, "no such external app")
	default:
		writeJSON(w, status, externalView(a))
	}
}

func (s *Service) registerApp(w http.ResponseWriter, r *http.Request, actor string) {
	var req appReq
	if !decodeLimit(w, r, &req, maxManifest+16<<10) {
		return
	}
	a, err := s.RegisterApp(r.Context(), actor, req.Manifest, req.ApprovedPermissions)
	s.writeApp(w, http.StatusCreated, a, err)
}

func (s *Service) updateApp(w http.ResponseWriter, r *http.Request, actor string) {
	var req appReq
	if !decodeLimit(w, r, &req, maxManifest+16<<10) {
		return
	}
	a, err := s.UpdateApp(r.Context(), actor, r.PathValue("id"), req.Manifest, req.ApprovedPermissions)
	s.writeApp(w, http.StatusOK, a, err)
}

func (s *Service) enableApp(enabled bool) func(http.ResponseWriter, *http.Request, string) {
	return func(w http.ResponseWriter, r *http.Request, actor string) {
		a, err := s.SetAppEnabled(r.Context(), actor, r.PathValue("id"), enabled)
		s.writeApp(w, http.StatusOK, a, err)
	}
}

func (s *Service) removeApp(w http.ResponseWriter, r *http.Request, actor string) {
	if err := s.RemoveApp(r.Context(), actor, r.PathValue("id")); err != nil {
		writeResult(w, 0, nil, err, "no such external app")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
