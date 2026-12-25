package main

import (
	"net/http"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
)

// access decides which stations and streams a caller sees. A viewer of the platform sees every one, registered or
// not; anyone else sees the objects permission's list gives them.
type access struct {
	az    *authz.Authorizer
	lists *dataaccess.Lists
	store *auth.Store
}

// readable authenticates the request and returns whether the caller may read the object with id of permission's
// type (a stream id such as XX_ST01_00_H_H_Z, or a station code). It writes 401 or 503 and returns false then.
func (a *access) readable(w http.ResponseWriter, r *http.Request, permission string) (func(id string) bool, bool) {
	t, ok := a.store.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return nil, false
	}
	if !a.az.AppAllows(t, permission) {
		return func(string) bool { return false }, true
	}
	all, err := a.az.CheckRelation(r.Context(), t.Principal, "viewer", authz.Platform)
	if err != nil {
		dataaccess.Unavailable(w, err)
		return nil, false
	}
	if all {
		return func(string) bool { return true }, true
	}
	set, err := a.lists.Objects(r.Context(), t.Principal, permission)
	if err != nil {
		dataaccess.Unavailable(w, err)
		return nil, false
	}
	return set.Has, true
}

// may is readable for one object; it writes 403 when the caller may not read it.
func (a *access) may(w http.ResponseWriter, r *http.Request, permission, id string) bool {
	can, ok := a.readable(w, r, permission)
	if !ok {
		return false
	}
	if !can(id) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return true
}
