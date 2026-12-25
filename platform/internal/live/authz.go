package live

import (
	"context"
	"errors"
	"log/slog"
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func feedName(id string) string {
	n, _ := resname.Build("feed", id)
	return n
}

func siteName(id string) string {
	n, _ := resname.Build("site", id)
	return n
}

func parentTuple(f Feed) authz.Tuple {
	return authz.Tuple{User: "site:" + f.SiteID, Relation: "parent", Object: "feed:" + f.ID}
}

// relate makes the feed's site its only parent; with deleted, it removes the feed's parents. A failure is logged and
// healed by the next Reconcile.
func (s *Service) relate(ctx context.Context, f Feed, deleted bool) {
	if err := s.relateFeed(context.WithoutCancel(ctx), f, deleted); err != nil {
		slog.Warn("live: relationships not written; the next start-up reconciles them", "feed", feedName(f.ID), "err", err)
	}
}

func (s *Service) relateFeed(ctx context.Context, f Feed, deleted bool) error {
	have, err := s.Authz.Backend().Read(ctx, authz.Filter{Object: "feed:" + f.ID, Relation: "parent"})
	if err != nil {
		return err
	}
	want := parentTuple(f)
	var writes, deletes []authz.Tuple
	if !deleted {
		writes = append(writes, want)
	}
	for _, t := range have {
		if deleted || t.User != want.User {
			deletes = append(deletes, t)
		}
	}
	return s.Authz.Write(ctx, writes, deletes)
}

// Reconcile rewrites every feed's parent from the store.
func (s *Service) Reconcile(ctx context.Context) error {
	feeds, err := s.Store.List(ctx)
	if err != nil {
		return err
	}
	for _, f := range feeds {
		if err := s.relateFeed(ctx, f, false); err != nil {
			return err
		}
	}
	return nil
}

func authenticated(auth.Token) bool { return true }

// permit checks every permission on its resource for an authenticated caller, writing 403 or 503 when one is not
// allowed.
func (s *Service) permit(w http.ResponseWriter, r *http.Request, t auth.Token, reqs ...authz.Request) bool {
	ok, err := s.Authz.BatchCheckToken(r.Context(), t, reqs)
	if errors.Is(err, authz.ErrUnavailable) {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return false
	}
	for _, yes := range ok {
		if !yes || err != nil {
			http.Error(w, "forbidden", http.StatusForbidden)
			return false
		}
	}
	return true
}

var platformName = resname.MustBuild("platform")
