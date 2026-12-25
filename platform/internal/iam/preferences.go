package iam

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"

	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
)

// MaxFavoriteApps bounds a person's favourite apps.
const MaxFavoriteApps = 50

var appIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

// ErrFavorites is a favourites list that is too long or names an invalid app id.
var ErrFavorites = errors.New("favorites")

// FavoriteApps is the person's favourite apps, in their order; empty when they have none.
func (s *Service) FavoriteApps(ctx context.Context, email string) ([]string, error) {
	var raw []byte
	err := s.db.QueryRow(ctx, `SELECT p.favorite_apps FROM user_preferences p JOIN users u ON u.id = p.user_id WHERE u.email = $1`,
		lowerEmail(email)).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return []string{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := []string{}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

// SetFavoriteApps replaces the person's favourite apps. Ids keep their first position; duplicates are dropped.
func (s *Service) SetFavoriteApps(ctx context.Context, email string, apps []string) ([]string, error) {
	out := make([]string, 0, len(apps))
	seen := map[string]bool{}
	for _, a := range apps {
		if !appIDPattern.MatchString(a) {
			return nil, fmt.Errorf("%w: %q is not an app id", ErrFavorites, a)
		}
		if !seen[a] {
			seen[a] = true
			out = append(out, a)
		}
	}
	if len(out) > MaxFavoriteApps {
		return nil, fmt.Errorf("%w: at most %d favourites", ErrFavorites, MaxFavoriteApps)
	}
	raw, _ := json.Marshal(out)
	tag, err := s.db.Exec(ctx, `INSERT INTO user_preferences (user_id, favorite_apps, updated_at)
		SELECT id, $2, now() FROM users WHERE email = $1
		ON CONFLICT (user_id) DO UPDATE SET favorite_apps = EXCLUDED.favorite_apps, updated_at = now()`, lowerEmail(email), raw)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return out, nil
}

func (s *Service) putMyFavorites(w http.ResponseWriter, r *http.Request, c signedtoken.Claims) {
	var body struct {
		Apps []string `json:"apps"`
	}
	if !decode(w, r, &body) {
		return
	}
	apps, err := s.SetFavoriteApps(r.Context(), c.Subject, body.Apps)
	switch {
	case errors.Is(err, ErrFavorites):
		writeError(w, http.StatusBadRequest, err.Error())
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not save")
	default:
		writeJSON(w, http.StatusOK, map[string]any{"apps": apps})
	}
}
