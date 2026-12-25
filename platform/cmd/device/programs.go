package main

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/programcfg"
	"github.com/openkaldera/kaldera/shared/release"
)

// checkProgram validates a spec and normalizes its config in place.
func checkProgram(p *wire.ProgramSpec) error {
	r := p.Release
	if r == nil {
		return fmt.Errorf("program %s: release is required", p.Name)
	}
	if err := release.CheckProgram(p.Name, r.Version, r.Platform); err != nil {
		return err
	}
	if r.Name != p.Name || !sha256Pattern.MatchString(r.SHA256) || r.Size <= 0 || r.Signature == "" || r.URL == "" {
		return fmt.Errorf("program %s: the release's name, sha256 (64 lowercase hex), size, signature and url are required", p.Name)
	}
	cfg, err := programcfg.Normalize(p.Config)
	if err != nil {
		return fmt.Errorf("program %s: %w", p.Name, err)
	}
	p.Config = cfg
	return nil
}

func checkPrograms(ps []wire.ProgramSpec) error {
	if len(ps) > maxPrograms {
		return fmt.Errorf("a station runs at most %d programs", maxPrograms)
	}
	seen := map[string]bool{}
	for i := range ps {
		if seen[ps[i].Name] {
			return fmt.Errorf("program %s is listed twice", ps[i].Name)
		}
		seen[ps[i].Name] = true
		if err := checkProgram(&ps[i]); err != nil {
			return err
		}
	}
	return nil
}

func (s *service) putProgram(w http.ResponseWriter, r *http.Request) {
	id, name := r.PathValue("id"), r.PathValue("name")
	tok, ok := s.requireStation(w, r, "device.desiredState.update", id)
	if !ok {
		return
	}
	st, ok := s.reg.Get(id)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	var in *wire.ProgramSpec
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10)).Decode(&in); err != nil {
		http.Error(w, "bad program: "+err.Error(), http.StatusBadRequest)
		return
	}
	if in != nil {
		if in.Name == "" {
			in.Name = name
		}
		if in.Name != name {
			http.Error(w, "the program's name is not the one in the path", http.StatusBadRequest)
			return
		}
		if err := checkProgram(in); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	} else if err := release.CheckProgram(name, "0.0.0", "any"); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	out, err := s.store.PutProgram(r.Context(), id, name, in, s.defaultDesired(st))
	if err != nil {
		slog.Error("persist desired program", "station", id, "program", name, "err", err)
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	version := ""
	if in != nil {
		version = in.Release.Version
	}
	slog.Info("desired program set", "station", id, "program", name, "version", version, "by", tok.Principal)
	writeJSON(w, named(out))
}

// heartbeatPrograms bounds what a station reports about its programs.
func heartbeatPrograms(ps []wire.ProgramStatus) []wire.ProgramStatus {
	if len(ps) > maxPrograms {
		ps = ps[:maxPrograms]
	}
	for i := range ps {
		p := &ps[i]
		p.Name, p.Version, p.Target = truncate(p.Name, 64), truncate(p.Version, 64), truncate(p.Target, 64)
		p.Run, p.Update, p.Detail = truncate(p.Run, 32), truncate(p.Update, 32), truncate(p.Detail, 1024)
	}
	return ps
}
