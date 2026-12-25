package fleet

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/shared/release"
)

const transferTimeout = 30 * time.Minute

type Service struct {
	Store Store
	Blobs Blobs
	Auth  *auth.Store
	Authz *authz.Authorizer
	// Device is called as the fleet service itself (service:fleet).
	Device Device
	// Keys are the trusted release public keys an upload's signature must verify with.
	Keys []ed25519.PublicKey
	Now  func() time.Time
	kick chan struct{}
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

func (s *Service) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/releases", s.listReleases)
	mux.HandleFunc("POST /v1/releases", s.upload)
	mux.HandleFunc("GET /v1/releases/{flavor}/{version}/{platform}", s.download)
	mux.HandleFunc("DELETE /v1/releases/{flavor}/{version}/{platform}", s.deleteRelease)
	mux.HandleFunc("GET /v1/rollouts", s.listRollouts)
	mux.HandleFunc("POST /v1/rollouts", s.startRollout)
	mux.HandleFunc("GET /v1/rollouts/{id}", s.getRollout)
	mux.HandleFunc("POST /v1/rollouts/{id}/pause", s.pause)
	mux.HandleFunc("POST /v1/rollouts/{id}/resume", s.resume)
	mux.HandleFunc("POST /v1/rollouts/{id}/abort", s.abort)
	s.programRoutes(mux)
}

func (s *Service) listReleases(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "fleet.releases.list", resname.Platform); !ok {
		return
	}
	rs, err := s.Store.Releases(r.Context())
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	if rs == nil {
		rs = []Release{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"releases": rs})
}

func (s *Service) upload(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.require(w, r, "fleet.releases.create", resname.Platform)
	if !ok {
		return
	}
	version, platform := r.Header.Get("X-Release-Version"), r.Header.Get("X-Release-Platform")
	flavor := cmp.Or(r.Header.Get("X-Release-Flavor"), release.Standard)
	sig := strings.TrimSpace(r.Header.Get("X-Release-Signature"))
	if err := release.CheckAgent(flavor, version, platform); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if sig == "" {
		http.Error(w, "X-Release-Signature is required", http.StatusBadRequest)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(transferTimeout))
	up, err := ReadUpload(s.Keys, flavor, version, platform, sig, r.Body)
	if errors.Is(err, ErrSignature) {
		http.Error(w, "the signature does not verify with a trusted release key", http.StatusUnprocessableEntity)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	defer up.Close()
	rel := up.Release
	rel.UploadedAt, rel.UploadedBy = s.now(), tok.Subject
	s.relate(r.Context(), releaseTuples(rel), nil)
	got, added, err := s.Store.AddRelease(r.Context(), rel)
	if err != nil {
		http.Error(w, "the release could not be stored", http.StatusInternalServerError)
		return
	}
	if !added {
		if got.SHA256 != rel.SHA256 {
			http.Error(w, "a different "+flavor+" build is stored as "+version+" for "+platform, http.StatusConflict)
			return
		}
		writeJSON(w, http.StatusOK, got)
		return
	}
	// The record is added first, so a second, different upload of the same version can never overwrite the bytes.
	body, err := up.Reader()
	if err == nil {
		err = s.Blobs.Put(r.Context(), BlobKey(flavor, version, platform), body, rel.Size)
	}
	if err != nil {
		slog.Error("fleet: store build", "name", rel.Name, "err", err)
		if derr := s.Store.DeleteRelease(context.WithoutCancel(r.Context()), flavor, version, platform); derr != nil {
			slog.Error("fleet: remove the release record of a build that was not stored", "err", derr)
		}
		http.Error(w, "the build could not be stored", http.StatusInternalServerError)
		return
	}
	slog.Info("fleet: release uploaded", "name", rel.Name, "sha256", rel.SHA256, "by", tok.Principal)
	writeJSON(w, http.StatusCreated, rel)
}

func (s *Service) download(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	flavor, version, platform := r.PathValue("flavor"), r.PathValue("version"), r.PathValue("platform")
	rel, err := s.Store.Release(r.Context(), flavor, version, platform)
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such release", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "fleet.releases.download", rel.Name) {
		return
	}
	rc, err := s.Blobs.Open(r.Context(), BlobKey(flavor, version, platform))
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such release", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "the build could not be read", http.StatusServiceUnavailable)
		return
	}
	defer rc.Close()
	// Stations on slow links need longer than the server's default write timeout for a whole build.
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(transferTimeout))
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(rel.Size, 10))
	w.Header().Set("X-Content-SHA256", rel.SHA256)
	if _, err := io.Copy(w, rc); err != nil {
		slog.Warn("fleet: download cut short", "name", rel.Name, "err", err)
	}
}

func (s *Service) deleteRelease(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	flavor, version, platform := r.PathValue("flavor"), r.PathValue("version"), r.PathValue("platform")
	name := agentReleaseName(flavor, version, platform)
	if _, err := s.Store.Release(r.Context(), flavor, version, platform); errors.Is(err, ErrNotFound) {
		http.Error(w, "no such release", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "fleet.releases.delete", name) {
		return
	}
	err := s.Store.Locked(r.Context(), func(ctx context.Context) error {
		ros, err := s.Store.Rollouts(ctx)
		if err != nil {
			return err
		}
		for _, ro := range ros {
			if ro.Active() && ro.Program == "" && ro.Flavor == flavor && ro.Version == version {
				return fmt.Errorf("%w: rollout %s uses %s", ErrConflict, ro.ID, version)
			}
		}
		return s.Store.DeleteRelease(ctx, flavor, version, platform)
	})
	switch {
	case errors.Is(err, ErrNotFound):
		http.Error(w, "no such release", http.StatusNotFound)
		return
	case errors.Is(err, ErrConflict):
		http.Error(w, err.Error(), http.StatusConflict)
		return
	case err != nil:
		http.Error(w, "the release could not be removed", http.StatusInternalServerError)
		return
	}
	s.relate(r.Context(), nil, releaseTuples(Release{Name: name}))
	if err := s.Blobs.Delete(r.Context(), BlobKey(flavor, version, platform)); err != nil {
		slog.Warn("fleet: build bytes left behind", "name", name, "err", err)
	}
	slog.Info("fleet: release removed", "name", name, "by", tok.Principal)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Service) listRollouts(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "fleet.rollouts.list", resname.Platform); !ok {
		return
	}
	ros, err := s.Store.Rollouts(r.Context())
	if err != nil {
		http.Error(w, "rollouts unavailable", http.StatusServiceUnavailable)
		return
	}
	if ros == nil {
		ros = []*Rollout{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"rollouts": ros})
}

func (s *Service) getRollout(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "fleet.rollouts.list", resname.Platform); !ok {
		return
	}
	ro, err := s.Store.Rollout(r.Context(), r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such rollout", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "rollouts unavailable", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, http.StatusOK, ro)
}

func (s *Service) startRollout(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.require(w, r, "fleet.rollouts.create", resname.Platform)
	if !ok {
		return
	}
	var q RolloutRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&q); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if err := q.Normalize(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	rels, err := s.Store.Releases(r.Context())
	var prels []ProgramRelease
	if err == nil {
		prels, err = s.Store.ProgramReleases(r.Context())
	}
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	builds := rolloutBuilds(rels, prels, q.Program, q.Flavor, q.Version)
	if len(builds) == 0 {
		what := q.Program
		if what == "" {
			what = "of the " + q.Flavor + " agent"
		}
		http.Error(w, "no release "+what+" "+q.Version, http.StatusBadRequest)
		return
	}
	rows, err := s.Device.Stations(r.Context())
	if err != nil {
		slog.Warn("fleet: device service", "err", err)
		http.Error(w, "the device service could not be reached", http.StatusBadGateway)
		return
	}
	known := byStation(rows)
	// An agent rollout updates only the stations running its flavor; a program rollout only those assigned it.
	inScope := func(row StationStatus) bool {
		if q.Program == "" {
			return row.AgentFlavor() == q.Flavor
		}
		_, ok := desiredProgram(row, q.Program)
		return ok
	}
	var scope []string
	if len(q.Stations) == 0 {
		for _, row := range rows {
			if inScope(row) {
				scope = append(scope, row.StationID)
			}
		}
	}
	for _, id := range q.Stations {
		row, ok := known[id]
		if !ok {
			http.Error(w, "station "+id+" is not known to the device service", http.StatusBadRequest)
			return
		}
		if !inScope(row) && q.Program == "" {
			http.Error(w, "station "+id+" runs the "+row.AgentFlavor()+" agent, not the "+q.Flavor+" agent", http.StatusBadRequest)
			return
		}
		if inScope(row) {
			scope = append(scope, id)
		}
	}
	for _, id := range scope {
		row := known[id]
		if _, ok := pickBuild(builds, row.Platform); row.Platform != "" && !ok {
			http.Error(w, "station "+id+" has no build for its platform "+row.Platform, http.StatusBadRequest)
			return
		}
	}
	rings, err := PlanRings(scope, q.Canary, q.Waves)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	now := s.now()
	id := newID(now)
	ro := &Rollout{ID: id, Name: rolloutName(id), Program: q.Program, Flavor: q.Flavor, Version: q.Version, State: Running, SoakMinutes: *q.SoakMinutes,
		TimeoutMinutes: *q.TimeoutMinutes, Rings: rings, CreatedAt: now, CreatedBy: tok.Subject, UpdatedAt: now,
		Track: Track{Stations: map[string]*Progress{}}}
	for i, g := range rings {
		for _, id := range g.Stations {
			row := known[id]
			ro.Stations = append(ro.Stations, RolloutStation{StationID: id, Ring: i, Platform: row.Platform,
				Version: ro.observe(row).version, Online: row.Online(), Healthy: row.Healthy()})
		}
	}
	s.relate(r.Context(), rolloutTuples(ro), nil)
	err = s.Store.Locked(r.Context(), func(ctx context.Context) error {
		all, err := s.Store.Rollouts(ctx)
		if err != nil {
			return err
		}
		for _, x := range all {
			if x.Active() {
				return ErrConflict
			}
		}
		return s.Store.PutRollout(ctx, ro)
	})
	if errors.Is(err, ErrConflict) {
		http.Error(w, "another rollout is running or paused", http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, "the rollout could not be stored", http.StatusInternalServerError)
		return
	}
	slog.Info("fleet: rollout started", "name", ro.Name, "program", ro.Program, "flavor", ro.Flavor, "version", ro.Version, "stations", len(ro.Stations), "by", tok.Principal)
	s.Kick()
	writeJSON(w, http.StatusCreated, ro)
}

// change runs fn on the rollout under the lock and stores it; fn returns ErrConflict when the rollout is not in a
// state it applies to.
func (s *Service) change(w http.ResponseWriter, r *http.Request, what string, fn func(ctx context.Context, ro *Rollout) error) {
	tok, ok := s.require(w, r, "fleet.rollouts.update", rolloutName(r.PathValue("id")))
	if !ok {
		return
	}
	var out *Rollout
	err := s.Store.Locked(r.Context(), func(ctx context.Context) error {
		ro, err := s.Store.Rollout(ctx, r.PathValue("id"))
		if err != nil {
			return err
		}
		if err := fn(ctx, ro); err != nil {
			return err
		}
		ro.UpdatedAt = s.now()
		out = ro
		return s.Store.PutRollout(ctx, ro)
	})
	switch {
	case errors.Is(err, ErrNotFound):
		http.Error(w, "no such rollout", http.StatusNotFound)
		return
	case errors.Is(err, ErrConflict):
		http.Error(w, strings.TrimPrefix(err.Error(), ErrConflict.Error()+": "), http.StatusConflict)
		return
	case err != nil:
		http.Error(w, "the rollout could not be changed", http.StatusInternalServerError)
		return
	}
	slog.Info("fleet: rollout "+what, "name", out.Name, "by", tok.Principal)
	s.Kick()
	writeJSON(w, http.StatusOK, out)
}

func (s *Service) pause(w http.ResponseWriter, r *http.Request) {
	s.change(w, r, "paused", func(_ context.Context, ro *Rollout) error {
		if ro.State != Running {
			return fmt.Errorf("%w: not running", ErrConflict)
		}
		ro.State = Paused
		return nil
	})
}

func (s *Service) resume(w http.ResponseWriter, r *http.Request) {
	s.change(w, r, "resumed", func(ctx context.Context, ro *Rollout) error {
		if ro.State != Paused && ro.State != Halted {
			return fmt.Errorf("%w: not paused or halted", ErrConflict)
		}
		if ro.State == Halted {
			all, err := s.Store.Rollouts(ctx)
			if err != nil {
				return err
			}
			for _, x := range all {
				if x.ID != ro.ID && x.Active() {
					return fmt.Errorf("%w: rollout %s is running or paused", ErrConflict, x.ID)
				}
			}
		}
		ro.resume(s.now())
		return nil
	})
}

func (s *Service) abort(w http.ResponseWriter, r *http.Request) {
	s.change(w, r, "aborted", func(ctx context.Context, ro *Rollout) error {
		if ro.State == Completed || ro.State == Aborted {
			return fmt.Errorf("%w: already %s", ErrConflict, ro.State)
		}
		ro.State = Aborted
		for _, p := range ro.Track.Stations {
			if p.Entered {
				p.Restore = true
			}
		}
		rels, err := s.Store.Releases(ctx)
		if err != nil {
			return err
		}
		// What cannot be set back now is retried by the controller.
		s.restore(ctx, ro, rels, nil)
		return nil
	})
}

func buildsOf(rels []Release, flavor, version string) map[string]Release {
	out := map[string]Release{}
	for _, r := range rels {
		if r.Flavor == flavor && r.Version == version {
			out[r.Platform] = r
		}
	}
	return out
}

func newID(now time.Time) string {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	return "ro-" + now.Format("20060102-150405") + "-" + hex.EncodeToString(b)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
