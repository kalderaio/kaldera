package fleet

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func agentReleaseName(flavor, version, platform string) string {
	n, _ := resname.Build("agent_release", flavor, version, platform)
	return n
}

func programName(name string) string {
	n, _ := resname.Build("program", name)
	return n
}

func programReleaseName(name, version, platform string) string {
	n, _ := resname.Build("program_release", name, version, platform)
	return n
}

func rolloutName(id string) string {
	n, _ := resname.Build("rollout", id)
	return n
}

// stationName names a station by its desired state, whose object is the station's: fleet knows stations by id only.
func stationName(id string) string {
	n, _ := resname.Build("desired_state", id)
	return n
}

// require authenticates the request and checks permission on resource, writing 401, 403 or 503 on failure.
func (s *Service) require(w http.ResponseWriter, r *http.Request, permission, resource string) (auth.Token, bool) {
	return s.Authz.Require(w, r, s.Auth, permission, resource)
}

func authenticated(auth.Token) bool { return true }

// permit checks permission on resource for an authenticated caller, writing 403 or 503 when it is not allowed.
// Handlers that look a resource up first use it, so a missing one is 404 for anyone signed in.
func (s *Service) permit(w http.ResponseWriter, r *http.Request, t auth.Token, permission, resource string) bool {
	ok, err := s.Authz.CheckToken(r.Context(), t, permission, resource)
	switch {
	case errors.Is(err, authz.ErrUnavailable):
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return false
	case err != nil:
		slog.Error("fleet: bad check", "permission", permission, "resource", resource, "err", err)
	}
	if !ok || err != nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return true
}

func objectOf(name string) string {
	o, _ := resname.Object(name)
	return o
}

func parentTuple(parent, child string) authz.Tuple {
	return authz.Tuple{User: objectOf(parent), Relation: "parent", Object: objectOf(child)}
}

func releaseTuples(r Release) []authz.Tuple {
	return []authz.Tuple{parentTuple(resname.Platform, r.Name)}
}

func programReleaseTuples(r ProgramRelease) []authz.Tuple {
	p := programName(r.Program)
	return []authz.Tuple{parentTuple(resname.Platform, p), parentTuple(p, r.Name)}
}

func rolloutTuples(ro *Rollout) []authz.Tuple {
	return []authz.Tuple{parentTuple(resname.Platform, ro.Name)}
}

// relate writes or deletes structural relationships; a failure is logged and healed by the next Reconcile.
func (s *Service) relate(ctx context.Context, writes, deletes []authz.Tuple) {
	if err := s.Authz.Write(context.WithoutCancel(ctx), writes, deletes); err != nil {
		slog.Warn("fleet: relationships not written; the next start-up reconciles them", "err", err)
	}
}

// Reconcile writes the relationships of every release, program and rollout from the store.
func (s *Service) Reconcile(ctx context.Context) error {
	rels, err := s.Store.Releases(ctx)
	if err != nil {
		return err
	}
	prels, err := s.Store.ProgramReleases(ctx)
	if err != nil {
		return err
	}
	ros, err := s.Store.Rollouts(ctx)
	if err != nil {
		return err
	}
	var ts []authz.Tuple
	for _, r := range rels {
		ts = append(ts, releaseTuples(r)...)
	}
	for _, r := range prels {
		ts = append(ts, programReleaseTuples(r)...)
	}
	for _, ro := range ros {
		ts = append(ts, rolloutTuples(ro)...)
	}
	slices.SortFunc(ts, func(a, b authz.Tuple) int { return strings.Compare(a.Object, b.Object) })
	ts = slices.Compact(ts)
	for len(ts) > 0 {
		n := min(len(ts), 100)
		if err := s.Authz.Write(ctx, ts[:n], nil); err != nil {
			return err
		}
		ts = ts[n:]
	}
	return nil
}
