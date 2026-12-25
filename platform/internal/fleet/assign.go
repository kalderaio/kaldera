package fleet

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/programcfg"
	"github.com/openkaldera/kaldera/shared/release"
)

type Assignment struct {
	Version string            `json:"version"`
	Config  map[string]string `json:"config"`
}

// assign sets a program in a station's desired state: the release of that version for the station's platform,
// else the one for any platform. Config keys are upper-cased (programcfg.Normalize).
func (s *Service) assign(w http.ResponseWriter, r *http.Request) {
	id, name := r.PathValue("id"), r.PathValue("name")
	tok, ok := s.require(w, r, "fleet.assignments.update", stationName(id))
	if !ok {
		return
	}
	var a Assignment
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&a); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	if err := release.CheckProgram(name, a.Version, AnyPlatform); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	cfg, err := programcfg.Normalize(a.Config)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	rels, err := s.Store.ProgramReleases(r.Context())
	if err != nil {
		http.Error(w, "releases unavailable", http.StatusServiceUnavailable)
		return
	}
	builds := programBuilds(rels, name, a.Version)
	if len(builds) == 0 {
		http.Error(w, "no release "+name+" "+a.Version, http.StatusBadRequest)
		return
	}
	row, found, err := s.station(r, id)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadGateway)
		return
	}
	if !found {
		http.Error(w, "station "+id+" is not known to the device service", http.StatusNotFound)
		return
	}
	rel, ok := pickProgram(builds, row.Platform)
	if !ok {
		msg := "station " + id + " has not reported its platform, and " + name + " " + a.Version + " has no release for any platform"
		if row.Platform != "" {
			msg = "no release of " + name + " " + a.Version + " for " + row.Platform + " or any platform"
		}
		http.Error(w, msg, http.StatusBadRequest)
		return
	}
	spec := &wire.ProgramSpec{Name: name, Release: rel.Wire(), Config: cfg}
	if err := s.Device.SetProgram(r.Context(), id, name, spec); err != nil {
		slog.Warn("fleet: set desired program", "station", id, "program", name, "err", err)
		http.Error(w, "the device service could not set the desired state", http.StatusBadGateway)
		return
	}
	slog.Info("fleet: program assigned", "station", id, "program", name, "version", a.Version, "platform", rel.Platform, "by", tok.Principal)
	writeJSON(w, http.StatusOK, spec)
}

func (s *Service) unassign(w http.ResponseWriter, r *http.Request) {
	id, name := r.PathValue("id"), r.PathValue("name")
	tok, ok := s.require(w, r, "fleet.assignments.update", stationName(id))
	if !ok {
		return
	}
	if err := release.CheckProgram(name, "0.0.0", AnyPlatform); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	err := s.Device.SetProgram(r.Context(), id, name, nil)
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "station "+id+" is not known to the device service", http.StatusNotFound)
		return
	}
	if err != nil {
		slog.Warn("fleet: remove desired program", "station", id, "program", name, "err", err)
		http.Error(w, "the device service could not set the desired state", http.StatusBadGateway)
		return
	}
	slog.Info("fleet: program unassigned", "station", id, "program", name, "by", tok.Principal)
	w.WriteHeader(http.StatusNoContent)
}

// station is the device service's status row of one station.
func (s *Service) station(r *http.Request, id string) (StationStatus, bool, error) {
	rows, err := s.Device.Stations(r.Context())
	if err != nil {
		slog.Warn("fleet: device service", "err", err)
		return StationStatus{}, false, errDevice
	}
	for _, row := range rows {
		if row.StationID == id {
			return row, true, nil
		}
	}
	return StationStatus{}, false, nil
}
