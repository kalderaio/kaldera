package iam

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// Profile pictures:
//
//	PUT    /v1/me/avatar              a signed-in person sets their own (JPEG or PNG body)
//	DELETE /v1/me/avatar              and removes it
//	GET    /v1/users/{email}/avatar   people (user tokens) see each other's; never service tokens or partners
//	GET    /v1/avatars?email=…        which of these people have a picture, and its version
//	DELETE /v1/users/{email}/avatar   admin: remove someone's (an admin cannot set one for someone else)
func (s *Service) avatarRoutes(mux *http.ServeMux) {
	mux.HandleFunc("PUT /v1/me/avatar", s.person(s.putMyAvatar))
	mux.HandleFunc("DELETE /v1/me/avatar", s.person(s.deleteMyAvatar))
	mux.HandleFunc("PUT /v1/me/favorites", s.person(s.putMyFavorites))
	mux.HandleFunc("GET /v1/users/{email}/avatar", s.person(s.getAvatar))
	mux.HandleFunc("GET /v1/avatars", s.person(s.getAvatarVersions))
	mux.HandleFunc("DELETE /v1/users/{email}/avatar", s.can("iam.users.update", s.adminDeleteAvatar))
}

// person admits signed-in people only: a staff photo is not for service tokens or partners.
func (s *Service) person(h func(http.ResponseWriter, *http.Request, signedtoken.Claims)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, ok := s.caller(w, r)
		if !ok {
			return
		}
		if c.Kind != "user" {
			writeError(w, http.StatusForbidden, "profile pictures are for signed-in people")
			return
		}
		h(w, r, c)
	}
}

func (s *Service) putMyAvatar(w http.ResponseWriter, r *http.Request, c signedtoken.Claims) {
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, AvatarMaxBytes+1))
	if err != nil {
		writeError(w, http.StatusRequestEntityTooLarge, ErrAvatarLarge.Error())
		return
	}
	switch err := s.SetAvatar(r.Context(), "user:"+c.Subject, c.Subject, data); {
	case errors.Is(err, ErrAvatarFormat), errors.Is(err, ErrAvatarLarge):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, "no account for this sign-in")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not save the picture")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Service) deleteMyAvatar(w http.ResponseWriter, r *http.Request, c signedtoken.Claims) {
	if err := s.RemoveAvatar(r.Context(), "user:"+c.Subject, c.Subject); err != nil {
		writeError(w, http.StatusInternalServerError, "could not remove the picture")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) getAvatar(w http.ResponseWriter, r *http.Request, _ signedtoken.Claims) {
	img, at, err := s.Avatar(r.Context(), r.PathValue("email"))
	if errors.Is(err, ErrNoAvatar) {
		writeError(w, http.StatusNotFound, "no profile picture")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the picture")
		return
	}
	etag := fmt.Sprintf(`"%d"`, at.UnixNano())
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=300")
	if strings.Contains(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Write(img)
}

func (s *Service) getAvatarVersions(w http.ResponseWriter, r *http.Request, _ signedtoken.Claims) {
	emails := r.URL.Query()["email"]
	if len(emails) == 0 || len(emails) > MaxAvatarVersions {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("give 1 to %d email parameters", MaxAvatarVersions))
		return
	}
	versions, err := s.AvatarVersions(r.Context(), emails)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the pictures")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": versions})
}

func (s *Service) adminDeleteAvatar(w http.ResponseWriter, r *http.Request, actor string) {
	if err := s.RemoveAvatar(r.Context(), actor, r.PathValue("email")); err != nil {
		writeError(w, http.StatusInternalServerError, "could not remove the picture")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
