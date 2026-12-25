package iam

import (
	"errors"
	"net/http"
)

// Groups:
//
//	GET    /v1/groups                 platform owner: every group with its members
//	POST   /v1/groups                 platform owner: {id, display_name, description, members?}
//	GET    /v1/groups/{id}            the group's members and owners
//	PUT    /v1/groups/{id}            the group's owner: the same body; members are replaced only when present
//	DELETE /v1/groups/{id}            the group's owner; its memberships and grants go with it
//	PUT    /v1/groups/{id}/members    the group's owner: {members: [{user, expires_at}]}
//
// What a group is granted is managed with bindings whose principal is group:<id>.
func (s *Service) groupRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/groups", s.can("iam.groups.list", s.listGroups))
	mux.HandleFunc("POST /v1/groups", s.can("iam.groups.create", s.createGroup))
	mux.HandleFunc("GET /v1/groups/{id}", s.onGroup("iam.groups.get", s.getGroup))
	mux.HandleFunc("PUT /v1/groups/{id}", s.onGroup("iam.groups.update", s.updateGroup))
	mux.HandleFunc("DELETE /v1/groups/{id}", s.onGroup("iam.groups.delete", s.deleteGroup))
	mux.HandleFunc("PUT /v1/groups/{id}/members", s.fresh(s.onGroup("iam.groups.update", s.setGroupMembers)))
}

// onGroup passes callers with permission on the group, and the platform's owners, who also learn when it is missing.
func (s *Service) onGroup(permission string, next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return s.manager(func(w http.ResponseWriter, r *http.Request, actor string) {
		ok, err := s.authz.Check(r.Context(), actor, permission, groupName(r.PathValue("id")))
		if err == nil && !ok {
			ok, err = s.authz.Check(r.Context(), actor, "iam.groups.list", platformName)
		}
		if err != nil || !ok {
			if err == nil {
				err = ErrForbidden
			}
			writeResult(w, 0, nil, invalidOrForbidden(err), "")
			return
		}
		next(w, r, actor)
	})
}

const groupBodyLimit = 256 << 10

func (s *Service) listGroups(w http.ResponseWriter, r *http.Request, _ string) {
	gs, err := s.ListGroups(r.Context())
	writeResult(w, http.StatusOK, map[string]any{"groups": gs}, err, "")
}

func (s *Service) getGroup(w http.ResponseWriter, r *http.Request, _ string) {
	g, err := s.GetGroup(r.Context(), r.PathValue("id"))
	writeResult(w, http.StatusOK, g, err, "no such group")
}

func (s *Service) createGroup(w http.ResponseWriter, r *http.Request, actor string) {
	var g Group
	if !decodeLimit(w, r, &g, groupBodyLimit) || (len(g.Members) > 0 && !s.recentMFA(w, r)) {
		return
	}
	g, err := s.CreateGroup(r.Context(), actor, g)
	if errors.Is(err, ErrGroupExists) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeResult(w, http.StatusCreated, g, err, "no such group")
}

func (s *Service) updateGroup(w http.ResponseWriter, r *http.Request, actor string) {
	var g Group
	if !decodeLimit(w, r, &g, groupBodyLimit) || (g.Members != nil && !s.recentMFA(w, r)) {
		return
	}
	g, err := s.UpdateGroup(r.Context(), actor, r.PathValue("id"), g)
	writeResult(w, http.StatusOK, g, err, "no such group")
}

func (s *Service) deleteGroup(w http.ResponseWriter, r *http.Request, actor string) {
	if err := s.DeleteGroup(r.Context(), actor, r.PathValue("id")); err != nil {
		writeResult(w, 0, nil, err, "no such group")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) setGroupMembers(w http.ResponseWriter, r *http.Request, actor string) {
	var req struct {
		Members []Member `json:"members"`
	}
	if !decodeLimit(w, r, &req, groupBodyLimit) {
		return
	}
	if req.Members == nil {
		req.Members = []Member{}
	}
	g, err := s.SetMembers(r.Context(), actor, r.PathValue("id"), req.Members)
	writeResult(w, http.StatusOK, g, err, "no such group")
}
