package access

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func targetName(id string) string {
	n, _ := resname.Build("access_target", id)
	return n
}

func grantName(id string) string {
	n, _ := resname.Build("access_grant", id)
	return n
}

func sessionName(id string) string {
	n, _ := resname.Build("station_session", id)
	return n
}

// stationName names a station by its desired state, whose object is the station's: access knows stations by id only.
func stationName(id string) string {
	n, _ := resname.Build("desired_state", id)
	return n
}

// grantTargetName is the resource a grant opens: an access target, or a station.
func grantTargetName(target string) string {
	if station, ok := strings.CutPrefix(target, "station:"); ok {
		return stationName(station)
	}
	return targetName(target)
}

// auditTarget is an access target's full name; a station grant's target is the station's object, station:<id>.
func auditTarget(target string) string {
	if strings.HasPrefix(target, "station:") {
		return target
	}
	return targetName(target)
}

func (g Grant) MarshalJSON() ([]byte, error) {
	type plain Grant
	return json.Marshal(struct {
		Name string `json:"name"`
		plain
	}{grantName(g.ID), plain(g)})
}

func (s Session) MarshalJSON() ([]byte, error) {
	type plain Session
	return json.Marshal(struct {
		Name string `json:"name"`
		plain
	}{sessionName(s.ID), plain(s)})
}

func authenticated(auth.Token) bool { return true }

// permit checks permission on resource for an authenticated caller, writing 403 or 503 when it is not allowed.
func (s *Service) permit(w http.ResponseWriter, r *http.Request, t auth.Token, permission, resource string) bool {
	ok, err := s.Authz.CheckToken(r.Context(), t, permission, resource)
	switch {
	case errors.Is(err, authz.ErrUnavailable):
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return false
	case err != nil:
		slog.Error("access: bad check", "permission", permission, "resource", resource, "err", err)
	}
	if !ok || err != nil {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return true
}

// Reconcile makes the platform the parent of exactly the configured targets.
func (s *Service) Reconcile(ctx context.Context) error {
	have, err := s.Authz.Backend().Read(ctx, authz.Filter{User: authz.Platform, Relation: "parent", Object: "access_target:"})
	if err != nil {
		return err
	}
	want := map[string]bool{}
	var writes, deletes []authz.Tuple
	for _, t := range s.Targets {
		o := "access_target:" + t.ID
		want[o] = true
		writes = append(writes, authz.Tuple{User: authz.Platform, Relation: "parent", Object: o})
	}
	for _, t := range have {
		if !want[t.Object] {
			deletes = append(deletes, t)
		}
	}
	for len(writes)+len(deletes) > 0 {
		nw := min(len(writes), 100)
		nd := min(len(deletes), 100-nw)
		if err := s.Authz.Write(ctx, writes[:nw], deletes[:nd]); err != nil {
			return err
		}
		writes, deletes = writes[nw:], deletes[nd:]
	}
	return nil
}
