package fleet

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func (s *Service) programRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/programs", s.listPrograms)
	mux.HandleFunc("POST /v1/programs/{name}/releases", s.uploadProgram)
	mux.HandleFunc("GET /v1/programs/{name}/releases/{version}/{platform}", s.downloadProgram)
	mux.HandleFunc("DELETE /v1/programs/{name}/releases/{version}/{platform}", s.deleteProgramRelease)
	mux.HandleFunc("PUT /v1/stations/{id}/programs/{name}", s.assign)
	mux.HandleFunc("DELETE /v1/stations/{id}/programs/{name}", s.unassign)
}

func (s *Service) listPrograms(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.require(w, r, "fleet.releases.list", resname.Platform); !ok {
		return
	}
	rels, err := s.Store.ProgramReleases(r.Context())
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	rows, err := s.Device.Stations(r.Context())
	if err != nil {
		slog.Warn("fleet: device service", "err", err)
		http.Error(w, "the device service could not be reached", http.StatusBadGateway)
		return
	}
	byName := map[string]*Program{}
	get := func(name string) *Program {
		p := byName[name]
		if p == nil {
			p = &Program{Name: programName(name), ID: name, Releases: []ProgramRelease{}, Stations: []string{}}
			byName[name] = p
		}
		return p
	}
	for _, rel := range rels {
		p := get(rel.Program)
		p.Releases = append(p.Releases, rel)
	}
	for _, row := range rows {
		for _, spec := range row.DesiredPrograms {
			p := get(spec.Name)
			p.Stations = append(p.Stations, row.StationID)
		}
	}
	out := make([]Program, 0, len(byName))
	for _, p := range byName {
		sort.Strings(p.Stations)
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	writeJSON(w, http.StatusOK, map[string]any{"programs": out})
}

func (s *Service) uploadProgram(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	name := r.PathValue("name")
	rels, err := s.Store.ProgramReleases(r.Context())
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	// The first release creates the program, in the platform.
	permission, resource := "fleet.releases.create", resname.Platform
	if slices.ContainsFunc(rels, func(x ProgramRelease) bool { return x.Program == name }) {
		permission, resource = "fleet.programs.publish", programName(name)
	}
	if !s.permit(w, r, tok, permission, resource) {
		return
	}
	version, platform := r.Header.Get("X-Release-Version"), r.Header.Get("X-Release-Platform")
	sig := strings.TrimSpace(r.Header.Get("X-Release-Signature"))
	if sig == "" {
		http.Error(w, "X-Release-Signature is required", http.StatusBadRequest)
		return
	}
	_ = http.NewResponseController(w).SetReadDeadline(time.Now().Add(transferTimeout))
	up, err := ReadProgramUpload(s.Keys, name, version, platform, sig, r.Body)
	if errors.Is(err, ErrSignature) {
		http.Error(w, "the signature does not verify with a trusted release key", http.StatusUnprocessableEntity)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	defer up.Close()
	rel := up.ProgramRelease
	rel.UploadedAt, rel.UploadedBy = s.now(), tok.Subject
	s.relate(r.Context(), programReleaseTuples(rel), nil)
	got, added, err := s.Store.AddProgramRelease(r.Context(), rel)
	if err != nil {
		http.Error(w, "the release could not be stored", http.StatusInternalServerError)
		return
	}
	if !added {
		if got.SHA256 != rel.SHA256 {
			http.Error(w, "a different bundle is stored as "+name+" "+version+" for "+platform, http.StatusConflict)
			return
		}
		writeJSON(w, http.StatusOK, got)
		return
	}
	body, err := up.Reader()
	if err == nil {
		err = s.Blobs.Put(r.Context(), ProgramBlobKey(name, version, platform), body, rel.Size)
	}
	if err != nil {
		slog.Error("fleet: store bundle", "program", name, "version", version, "platform", platform, "err", err)
		if derr := s.Store.DeleteProgramRelease(context.WithoutCancel(r.Context()), name, version, platform); derr != nil {
			slog.Error("fleet: remove the release record of a bundle that was not stored", "err", derr)
		}
		http.Error(w, "the bundle could not be stored", http.StatusInternalServerError)
		return
	}
	slog.Info("fleet: program release uploaded", "name", rel.Name, "sha256", rel.SHA256, "by", tok.Principal)
	writeJSON(w, http.StatusCreated, rel)
}

func (s *Service) downloadProgram(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	name, version, platform := r.PathValue("name"), r.PathValue("version"), r.PathValue("platform")
	rel, err := s.Store.ProgramRelease(r.Context(), name, version, platform)
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such release", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "fleet.releases.download", programReleaseName(name, version, platform)) {
		return
	}
	rc, err := s.Blobs.Open(r.Context(), ProgramBlobKey(name, version, platform))
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such release", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "the bundle could not be read", http.StatusServiceUnavailable)
		return
	}
	defer rc.Close()
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(transferTimeout))
	w.Header().Set("Content-Type", "application/gzip")
	w.Header().Set("Content-Length", strconv.FormatInt(rel.Size, 10))
	w.Header().Set("X-Content-SHA256", rel.SHA256)
	if _, err := io.Copy(w, rc); err != nil {
		slog.Warn("fleet: download cut short", "program", name, "version", version, "platform", platform, "err", err)
	}
}

// errDevice means the device service could not be asked.
var errDevice = errors.New("the device service could not be reached")

func (s *Service) deleteProgramRelease(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	name, version, platform := r.PathValue("name"), r.PathValue("version"), r.PathValue("platform")
	if _, err := s.Store.ProgramRelease(r.Context(), name, version, platform); errors.Is(err, ErrNotFound) {
		http.Error(w, "no such release", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "fleet.releases.delete", programReleaseName(name, version, platform)) {
		return
	}
	err := s.Store.Locked(r.Context(), func(ctx context.Context) error {
		if _, err := s.Store.ProgramRelease(ctx, name, version, platform); err != nil {
			return err
		}
		ros, err := s.Store.Rollouts(ctx)
		if err != nil {
			return err
		}
		for _, ro := range ros {
			if ro.Program == name && needsWork(ro) && ro.usesProgram(version, platform) {
				return fmt.Errorf("%w: rollout %s uses %s %s", ErrConflict, ro.ID, name, version)
			}
		}
		rows, err := s.Device.Stations(ctx)
		if err != nil {
			slog.Warn("fleet: device service", "err", err)
			return errDevice
		}
		for _, row := range rows {
			if spec, ok := desiredProgram(row, name); ok && spec.Release != nil && spec.Release.Version == version && spec.Release.Platform == platform {
				return fmt.Errorf("%w: station %s runs %s %s", ErrConflict, row.StationID, name, version)
			}
		}
		return s.Store.DeleteProgramRelease(ctx, name, version, platform)
	})
	switch {
	case errors.Is(err, ErrNotFound):
		http.Error(w, "no such release", http.StatusNotFound)
		return
	case errors.Is(err, ErrConflict):
		http.Error(w, strings.TrimPrefix(err.Error(), ErrConflict.Error()+": "), http.StatusConflict)
		return
	case errors.Is(err, errDevice):
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	case err != nil:
		http.Error(w, "the release could not be removed", http.StatusInternalServerError)
		return
	}
	s.relate(r.Context(), nil, []authz.Tuple{parentTuple(programName(name), programReleaseName(name, version, platform))})
	if err := s.Blobs.Delete(r.Context(), ProgramBlobKey(name, version, platform)); err != nil {
		slog.Warn("fleet: bundle bytes left behind", "program", name, "version", version, "platform", platform, "err", err)
	}
	slog.Info("fleet: program release removed", "name", programReleaseName(name, version, platform), "by", tok.Principal)
	w.WriteHeader(http.StatusNoContent)
}
