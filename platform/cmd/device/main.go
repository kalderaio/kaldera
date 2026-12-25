// Command device manages what each station should run and tracks whether stations and gateways are reporting.
//
// Endpoints:
//
//	GET  /v1/stations/{id}/desired-state   device.desiredState.get: the station's device, or an operator.
//	PUT  /v1/stations/{id}/desired-state   device.desiredState.update (operator). Bumps the version atomically;
//	                                       keeps the agent build and the programs when the body names none.
//	PUT  /v1/stations/{id}/desired-state/agent  As PUT. Sets only the agent build (an AgentRelease, or null to clear).
//	PUT  /v1/stations/{id}/desired-state/programs/{name}  As PUT. Sets only that program (a ProgramSpec, or null).
//	PUT  /v1/stations/{id}/desired-state/logs  As PUT. Asks for full logs until a time at most 2 h away (a
//	                                       LogRequest, or null to stop).
//	PUT  /v1/stations/{id}/desired-state/remote-access  As PUT. Asks the station to join the private network for a
//	                                       session until a time at most 2 h away (a RemoteAccessRequest, or null to end).
//	PUT  /v1/stations/{id}/desired-state/clips  As PUT. Sets the camera clips the station should upload (a list of
//	                                       ClipRequest; empty clears). The live service owns this list.
//	POST /v1/stations/{id}/heartbeat       device.heartbeats.create: the station's device. Answers with the desired
//	                                       state's version.
//	GET  /v1/stations/status               device.status.read, or the rows of the stations one views. Online if the
//	                                       last heartbeat is under 60 seconds old.
//	POST /v1/gateways/{id}/status          the gateway itself. Its full status (edge/internal/gateway Status), every 10 s.
//	GET  /v1/gateways                      device.status.read. Latest status per gateway, online if under 30 s old.
//	GET  /v1/gateways/{id}                 device.status.read.
//	GET  /v1/gateways/{id}/desired-state   the gateway itself. Its sources, stream mappings, canary and link probes,
//	                                       built from the registry; the ETag is the version.
//
// A station is named by its desired state, //device.openkaldera.org/stations/{id}/desiredState, and checked on the
// station of the authorization model; a gateway is //device.openkaldera.org/gateways/{id}, the principal device:{id}.
// Devices listed in AUTH_CERT_ONLY_DEVICES must present their certificate.
//
// Gateway status lets the health service and console see acquisition (layer 3) without reaching into the office LAN.
//
// State: with DEVICE_DATABASE_URL it lives in PostgreSQL and the service can run as several replicas;
// otherwise desired state is in DEVICE_STATE_FILE and heartbeats in memory (one replica, development).
// Environment:
//
//	DEVICE_ADDR          default :8084
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE
//	STATIONS_REGISTRY_URL, STATIONS_REGISTRY_TOKEN  required: the stations (internal/stations)
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  OpenFGA (see internal/authz); required
//	DEVICE_DATABASE_URL  PostgreSQL; required with KALDERA_ENV=production
//	DEVICE_MIGRATE       auto (default) or check, as for IAM
//	DEVICE_STATE_FILE    default .state/device.json, when there is no database
//	DEVICE_MTLS_ADDR, DEVICE_TLS_CERT, DEVICE_TLS_KEY, DEVICE_CLIENT_CA  optional device mTLS listener
//
// "device migrate up|status|check" manages the schema and exits; the migration Job runs "up", the Deployment
// runs with DEVICE_MIGRATE=check.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"regexp"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/devicestore"
	"github.com/openkaldera/kaldera/platform/internal/registry"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/stations"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	onlineWindow        = 60 * time.Second
	maxComponents       = 50
	maxPrograms         = 50
	gatewayOnlineWindow = 30 * time.Second
	defaultSampleMS     = 1000
)

type service struct {
	auth  *auth.Store
	authz *authz.Authorizer
	reg   *stations.Registry
	store devicestore.Store
}

func main() {
	server.SetupLogging("device")
	ctx := context.Background()

	if len(os.Args) > 1 {
		dsn := os.Getenv("DEVICE_DATABASE_URL")
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: DEVICE_DATABASE_URL=... device migrate up|status|check")
			os.Exit(2)
		}
		must(server.RefuseDevSecret("DEVICE_DATABASE_URL", dsn))
		mctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
		code := devicestore.MigrateCommand(mctx, dsn, os.Args[2], os.Stdout)
		cancel()
		os.Exit(code)
	}

	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	reg, err := stations.FromEnv(context.Background())
	must(err)

	var store devicestore.Store
	if dsn := os.Getenv("DEVICE_DATABASE_URL"); dsn != "" {
		must(server.RefuseDevSecret("DEVICE_DATABASE_URL", dsn))
		mctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		store, err = devicestore.OpenPostgres(mctx, dsn, server.Addr("DEVICE_MIGRATE", "auto"))
		cancel()
		must(err)
		slog.Info("state in PostgreSQL")
	} else {
		if server.Production() {
			slog.Error("DEVICE_DATABASE_URL is required with KALDERA_ENV=production")
			os.Exit(2)
		}
		store, err = devicestore.OpenFile(server.Addr("DEVICE_STATE_FILE", ".state/device.json"))
		must(err)
		slog.Info("state in a file; run one replica only")
	}
	defer store.Close()

	s := &service{auth: authStore, authz: az, reg: reg, store: store}
	go s.reconcileEvery(ctx, 5*time.Minute)
	tlsAddr, tlsCfg, err := server.DeviceTLSFromEnv("DEVICE")
	must(err)
	must(server.RunWith(server.Options{Name: "device", Addr: server.Addr("DEVICE_ADDR", ":8084"),
		Ready:   []server.Check{{Name: "state", Func: store.Ping}, {Name: "authz", Func: az.Ready}},
		TLSAddr: tlsAddr, TLS: tlsCfg}, s.handler()))
}

func (s *service) handler() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stations/{id}/desired-state", s.getDesired)
	mux.HandleFunc("PUT /v1/stations/{id}/desired-state", s.putDesired)
	mux.HandleFunc("PUT /v1/stations/{id}/desired-state/agent", s.putAgent)
	mux.HandleFunc("PUT /v1/stations/{id}/desired-state/programs/{name}", s.putProgram)
	mux.HandleFunc("PUT /v1/stations/{id}/desired-state/logs", s.putLogs)
	mux.HandleFunc("PUT /v1/stations/{id}/desired-state/remote-access", s.putRemoteAccess)
	mux.HandleFunc("PUT /v1/stations/{id}/desired-state/clips", s.putClips)
	mux.HandleFunc("POST /v1/stations/{id}/heartbeat", s.heartbeat)
	mux.HandleFunc("GET /v1/stations/status", s.status)
	mux.HandleFunc("POST /v1/gateways/{id}/status", s.gatewayStatus)
	mux.HandleFunc("GET /v1/gateways", s.listGateways)
	mux.HandleFunc("GET /v1/gateways/{id}", s.getGateway)
	mux.HandleFunc("GET /v1/gateways/{id}/desired-state", s.getGatewayDesired)
	return mux
}

// desiredName is a station's resource in this service, or "" for an id no name can hold.
func desiredName(station string) string {
	n, err := resname.Build("desired_state", station)
	if err != nil {
		return ""
	}
	return n
}

// requireStation authenticates the request, answers 404 for a station this service does not know, and checks
// permission on the station.
func (s *service) requireStation(w http.ResponseWriter, r *http.Request, permission, station string) (auth.Token, bool) {
	t, ok := s.auth.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return t, false
	}
	name := desiredName(station)
	if _, known := s.reg.Get(station); !known || name == "" {
		http.Error(w, "unknown station", http.StatusNotFound)
		return auth.Token{}, false
	}
	allowed, err := s.authz.CheckToken(r.Context(), t, permission, name)
	switch {
	case errors.Is(err, authz.ErrUnavailable):
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return auth.Token{}, false
	case err != nil || !allowed:
		http.Error(w, "forbidden", http.StatusForbidden)
		return auth.Token{}, false
	}
	return t, true
}

// reconcile writes, for every station this service knows, that it is in the platform and that its agent is its
// device. The registry places its stations in volcanoes too.
func (s *service) reconcile(ctx context.Context) error {
	var ts []authz.Tuple
	for _, st := range s.reg.All() {
		if desiredName(st.ID) == "" {
			continue
		}
		ts = append(ts, authz.Tuple{User: authz.Platform, Relation: "parent", Object: "station:" + st.ID},
			authz.Tuple{User: "device:" + st.ID, Relation: "device", Object: "station:" + st.ID})
	}
	var errs []error
	for len(ts) > 0 {
		n := min(len(ts), 100)
		errs = append(errs, s.authz.Write(ctx, ts[:n], nil))
		ts = ts[n:]
	}
	return errors.Join(errs...)
}

// reconcileEvery runs reconcile now and then every interval, so stations the registry adds are covered.
func (s *service) reconcileEvery(ctx context.Context, interval time.Duration) {
	for {
		wait := interval
		if err := s.reconcile(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("station relationships not written; retrying", "err", err)
			wait = 10 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// named returns a desired state with its resource name, for a response.
func named(ds wire.DesiredState) wire.DesiredState {
	ds.Name = desiredName(ds.StationID)
	return ds
}

func (s *service) defaultDesired(st stations.Station) wire.DesiredState {
	return wire.DesiredState{StationID: st.ID, SampleIntervalMS: defaultSampleMS, Channels: st.Channels}
}

func (s *service) getDesired(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.requireStation(w, r, "device.desiredState.get", id); !ok {
		return
	}
	st, ok := s.reg.Get(id)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	ds, found, err := s.store.Desired(r.Context(), id)
	if err != nil {
		slog.Error("desired state", "station", id, "err", err)
		http.Error(w, "state unavailable", http.StatusServiceUnavailable)
		return
	}
	if !found {
		ds = s.defaultDesired(st)
	}
	writeJSON(w, named(ds))
}

func (s *service) putDesired(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.requireStation(w, r, "device.desiredState.update", id); !ok {
		return
	}
	st, ok := s.reg.Get(id)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	var in wire.DesiredState
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&in); err != nil {
		http.Error(w, "bad desired state: "+err.Error(), http.StatusBadRequest)
		return
	}
	in.Name = ""
	if in.SampleIntervalMS < 10 || in.SampleIntervalMS > 3600000 {
		http.Error(w, "sample_interval_ms must be between 10 and 3600000", http.StatusBadRequest)
		return
	}
	if len(in.Channels) == 0 {
		in.Channels = s.defaultDesired(st).Channels
	}
	for _, c := range in.Channels {
		if unit, ok := s.reg.Channel(id, c.ID); !ok || unit != c.Unit {
			http.Error(w, "channel "+c.ID+" is not registered for "+id+" with that unit", http.StatusBadRequest)
			return
		}
	}
	// The agent build and the programs belong to the fleet service; a configuration change that does not name them
	// keeps them. An empty programs list removes every program.
	if in.Agent == nil || in.Programs == nil || in.Logs == nil || in.RemoteAccess == nil || in.Clips == nil {
		cur, found, err := s.store.Desired(r.Context(), id)
		if err != nil {
			http.Error(w, "state unavailable", http.StatusServiceUnavailable)
			return
		}
		if found && in.Agent == nil {
			in.Agent = cur.Agent
		}
		if found && in.Programs == nil {
			in.Programs = cur.Programs
		}
		if found && in.Logs == nil {
			in.Logs = cur.Logs
		}
		if found && in.RemoteAccess == nil {
			in.RemoteAccess = cur.RemoteAccess
		}
		if found && in.Clips == nil {
			in.Clips = cur.Clips
		}
	}
	if in.Agent != nil {
		if err := checkAgent(in.Agent); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	if err := checkPrograms(in.Programs); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if err := checkClips(in.Clips); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if in.Logs != nil {
		if err := checkLogs(in.Logs, time.Now(), true); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	if in.RemoteAccess != nil {
		if err := checkRemoteAccess(in.RemoteAccess, time.Now(), true); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	out, err := s.store.PutDesired(r.Context(), id, in)
	if err != nil {
		slog.Error("persist desired state", "station", id, "err", err)
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, named(out))
}

var sha256Pattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func checkAgent(a *wire.AgentRelease) error {
	if err := release.CheckAgent(a.Flavor, a.Version, a.Platform); err != nil {
		return err
	}
	if !sha256Pattern.MatchString(a.SHA256) || a.Size <= 0 || a.Signature == "" || a.URL == "" {
		return fmt.Errorf("agent: sha256 (64 lowercase hex), size, signature and url are required")
	}
	return nil
}

func (s *service) putAgent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tok, ok := s.requireStation(w, r, "device.desiredState.update", id)
	if !ok {
		return
	}
	st, ok := s.reg.Get(id)
	if !ok {
		http.Error(w, "unknown station", http.StatusNotFound)
		return
	}
	var in *wire.AgentRelease
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&in); err != nil {
		http.Error(w, "bad agent release: "+err.Error(), http.StatusBadRequest)
		return
	}
	if in != nil {
		if err := checkAgent(in); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	out, err := s.store.PutAgent(r.Context(), id, in, s.defaultDesired(st))
	if err != nil {
		slog.Error("persist desired agent", "station", id, "err", err)
		http.Error(w, "could not store the desired state", http.StatusServiceUnavailable)
		return
	}
	version := ""
	if in != nil {
		version = in.Version
	}
	slog.Info("desired agent set", "station", id, "agent", version, "by", tok.Principal)
	writeJSON(w, named(out))
}

func (s *service) heartbeat(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.requireStation(w, r, "device.heartbeats.create", id); !ok {
		return
	}
	var hb wire.Heartbeat
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512<<10)).Decode(&hb); err != nil {
		http.Error(w, "bad heartbeat", http.StatusBadRequest)
		return
	}
	if len(hb.Components) > maxComponents {
		hb.Components = hb.Components[:maxComponents]
	}
	err := s.store.PutHeartbeat(r.Context(), id, devicestore.Heartbeat{LastSeen: time.Now().UTC(),
		PendingBytes: hb.PendingBytes, AgentVersion: hb.AgentVersion, Components: hb.Components,
		Platform: truncate(hb.Platform, 64), Flavor: truncate(hb.Flavor, 64), Update: hb.Update, Programs: heartbeatPrograms(hb.Programs),
		RemoteAccess: heartbeatRemoteAccess(hb.RemoteAccess), Recordings: heartbeatRecordings(hb.Recordings), Clips: heartbeatClips(hb.Clips)})
	if err != nil {
		http.Error(w, "state unavailable", http.StatusServiceUnavailable)
		return
	}
	// Older agents ignore the body.
	var out wire.HeartbeatResponse
	if ds, found, err := s.store.Desired(r.Context(), id); err == nil && found {
		out.DesiredVersion = ds.Version
	}
	writeJSON(w, out)
}

func (s *service) status(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.auth.Require(w, r, func(auth.Token) bool { return true })
	if !ok {
		return
	}
	viewable, err := s.viewableStations(r.Context(), tok)
	if err != nil {
		http.Error(w, "authorization unavailable", http.StatusServiceUnavailable)
		return
	}
	now := time.Now().UTC()
	desired, err1 := s.store.AllDesired(r.Context())
	beats, err2 := s.store.Heartbeats(r.Context())
	if err1 != nil || err2 != nil {
		http.Error(w, "state unavailable", http.StatusServiceUnavailable)
		return
	}
	type row struct {
		Name                string                    `json:"name"`
		StationID           string                    `json:"station_id"`
		Status              string                    `json:"status"`
		LastSeen            time.Time                 `json:"last_seen,omitempty"`
		PendingBytes        int64                     `json:"pending_bytes"`
		AgentVersion        string                    `json:"agent_version,omitempty"`
		DesiredVersion      int64                     `json:"desired_version"`
		Channels            []wire.Channel            `json:"channels"`
		SampleIntervalMS    int                       `json:"sample_interval_ms"`
		Components          []wire.ComponentHealth    `json:"components,omitempty"`
		Platform            string                    `json:"platform,omitempty"`
		Flavor              string                    `json:"flavor,omitempty"`
		Update              *wire.UpdateStatus        `json:"update,omitempty"`
		Agent               *wire.AgentRelease        `json:"agent,omitempty"`
		Programs            []wire.ProgramStatus      `json:"programs,omitempty"`
		DesiredPrograms     []wire.ProgramSpec        `json:"desired_programs,omitempty"`
		Logs                *wire.LogRequest          `json:"logs,omitempty"`
		DesiredRemoteAccess *wire.RemoteAccessRequest `json:"desired_remote_access,omitempty"`
		RemoteAccess        *wire.RemoteAccessStatus  `json:"remote_access,omitempty"`
		Recordings          []wire.RecordingIndex     `json:"recordings,omitempty"`
		Clips               []wire.ClipStatus         `json:"clips,omitempty"`
		DesiredClips        []wire.ClipRequest        `json:"desired_clips,omitempty"`
	}
	rows := []row{}
	for _, st := range s.reg.All() {
		if viewable != nil && !viewable[st.ID] {
			continue
		}
		ds, ok := desired[st.ID]
		if !ok {
			ds = s.defaultDesired(st)
		}
		rw := row{Name: desiredName(st.ID), StationID: st.ID, Status: "never_seen", DesiredVersion: ds.Version, Channels: ds.Channels,
			SampleIntervalMS: ds.SampleIntervalMS, Agent: ds.Agent, DesiredPrograms: ds.Programs, Logs: ds.Logs,
			DesiredRemoteAccess: ds.RemoteAccess, DesiredClips: ds.Clips}
		if hb, ok := beats[st.ID]; ok {
			rw.LastSeen, rw.PendingBytes, rw.AgentVersion, rw.Status = hb.LastSeen, hb.PendingBytes, hb.AgentVersion, "offline"
			rw.Components, rw.Platform, rw.Flavor, rw.Update, rw.Programs = hb.Components, hb.Platform, hb.Flavor, hb.Update, hb.Programs
			rw.RemoteAccess, rw.Recordings, rw.Clips = hb.RemoteAccess, hb.Recordings, hb.Clips
			if now.Sub(hb.LastSeen) < onlineWindow {
				rw.Status = "online"
			}
		}
		rows = append(rows, rw)
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].StationID < rows[j].StationID })
	writeJSON(w, map[string]any{"stations": rows, "checked_at": now})
}

type gatewayReport struct {
	Name       string          `json:"name"`
	ID         string          `json:"id"`
	ReceivedAt time.Time       `json:"received_at"`
	Online     bool            `json:"online"`
	Status     json.RawMessage `json:"status"`
	// DesiredVersion is the version of the desired state the registry gives the gateway now; the gateway reports
	// the one it applied in its status.
	DesiredVersion string `json:"desired_version,omitempty"`
}

func (s *service) gatewayStatus(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	name, err := resname.Build("gateway", id)
	if err != nil {
		http.Error(w, "unknown gateway", http.StatusNotFound)
		return
	}
	if _, ok := s.authz.Require(w, r, s.auth, "device.gateways.reportStatus", name); !ok {
		return
	}
	var raw json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&raw); err != nil || len(raw) == 0 || raw[0] != '{' {
		http.Error(w, "bad gateway status: a JSON object is required", http.StatusBadRequest)
		return
	}
	if err := s.store.PutGateway(r.Context(), devicestore.Gateway{ID: id, ReceivedAt: time.Now().UTC(), Status: raw}); err != nil {
		http.Error(w, "state unavailable", http.StatusServiceUnavailable)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *service) gatewayList(ctx context.Context) ([]gatewayReport, error) {
	gs, err := s.store.Gateways(ctx)
	if err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	out := make([]gatewayReport, 0, len(gs))
	for _, g := range gs {
		name, _ := resname.Build("gateway", g.ID)
		rep := gatewayReport{Name: name, ID: g.ID, ReceivedAt: g.ReceivedAt, Online: now.Sub(g.ReceivedAt) <= gatewayOnlineWindow, Status: g.Status}
		if ds, ok := s.gatewayDesired(g.ID); ok {
			rep.DesiredVersion = ds.Version
		}
		out = append(out, rep)
	}
	return out, nil
}

// gatewayDesired builds a gateway's desired state from the registry's network document as last read.
func (s *service) gatewayDesired(id string) (wire.GatewayDesiredState, bool) {
	d := s.reg.Network()
	if d == nil {
		return wire.GatewayDesiredState{}, false
	}
	ds, ok := registry.GatewayDesired(d, id)
	if ok {
		ds.Name, _ = resname.Build("gateway", id)
	}
	return ds, ok
}

// getGatewayDesired answers the gateway with what it should run. The ETag is the version, so a gateway polling with
// If-None-Match gets 304 until the registry changes.
func (s *service) getGatewayDesired(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	name, err := resname.Build("gateway", id)
	if err != nil {
		http.Error(w, "unknown gateway", http.StatusNotFound)
		return
	}
	if _, ok := s.authz.Require(w, r, s.auth, "device.gateways.getDesiredState", name); !ok {
		return
	}
	if s.reg.Network() == nil {
		http.Error(w, "the registry has not been read yet", http.StatusServiceUnavailable)
		return
	}
	ds, ok := s.gatewayDesired(id)
	if !ok {
		http.Error(w, "the registry has no gateway "+id, http.StatusNotFound)
		return
	}
	etag := `"` + ds.Version + `"`
	w.Header().Set("ETag", etag)
	if r.Header.Get("If-None-Match") == etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	writeJSON(w, ds)
}

func (s *service) listGateways(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authz.Require(w, r, s.auth, "device.status.read", resname.Platform); !ok {
		return
	}
	list, err := s.gatewayList(r.Context())
	if err != nil {
		http.Error(w, "state unavailable", http.StatusServiceUnavailable)
		return
	}
	writeJSON(w, map[string]any{"gateways": list})
}

func (s *service) getGateway(w http.ResponseWriter, r *http.Request) {
	if _, ok := s.authz.Require(w, r, s.auth, "device.status.read", resname.Platform); !ok {
		return
	}
	list, err := s.gatewayList(r.Context())
	if err != nil {
		http.Error(w, "state unavailable", http.StatusServiceUnavailable)
		return
	}
	for _, g := range list {
		if g.ID == r.PathValue("id") {
			writeJSON(w, g)
			return
		}
	}
	http.Error(w, "unknown gateway", http.StatusNotFound)
}

// viewableStations returns the stations whose status the token may read, or nil for all of them.
func (s *service) viewableStations(ctx context.Context, t auth.Token) (map[string]bool, error) {
	all, err := s.authz.CheckToken(ctx, t, "device.status.read", resname.Platform)
	if err != nil || all {
		return nil, err
	}
	ids, err := s.authz.ListObjectsToken(ctx, t, "device.stations.getStatus")
	if err != nil {
		return nil, err
	}
	m := make(map[string]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	return m, nil
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(v)
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
