// Package devicestore keeps the device service's state: desired configuration per station, the latest
// heartbeat per station, and the latest status each gateway pushed.
//
// Two implementations: File (one replica, development) and Postgres (any number of replicas). In Postgres every
// change is a single statement, so replicas never hand out the same desired-state version.
package devicestore

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"sort"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/durable"
)

// Heartbeat is a station's latest report.
type Heartbeat struct {
	LastSeen     time.Time                `json:"last_seen"`
	PendingBytes int64                    `json:"pending_bytes"`
	AgentVersion string                   `json:"agent_version"`
	Components   []wire.ComponentHealth   `json:"components,omitempty"`
	Platform     string                   `json:"platform,omitempty"`
	Flavor       string                   `json:"flavor,omitempty"`
	Update       *wire.UpdateStatus       `json:"update,omitempty"`
	Programs     []wire.ProgramStatus     `json:"programs,omitempty"`
	RemoteAccess *wire.RemoteAccessStatus `json:"remote_access,omitempty"`
	Recordings   []wire.RecordingIndex    `json:"recordings,omitempty"`
	Clips        []wire.ClipStatus        `json:"clips,omitempty"`
}

// Gateway is a gateway's latest pushed status.
type Gateway struct {
	ID         string          `json:"id"`
	ReceivedAt time.Time       `json:"received_at"`
	Status     json.RawMessage `json:"status"`
}

// Store is the device service's state.
type Store interface {
	Desired(ctx context.Context, station string) (wire.DesiredState, bool, error)
	AllDesired(ctx context.Context) (map[string]wire.DesiredState, error)
	// PutDesired stores a new desired state and returns it with the next version, assigned atomically.
	PutDesired(ctx context.Context, station string, ds wire.DesiredState) (wire.DesiredState, error)
	// PutAgent sets only the Agent field (nil clears it) and bumps the version; def is stored, with the agent,
	// when the station has no desired state yet.
	PutAgent(ctx context.Context, station string, agent *wire.AgentRelease, def wire.DesiredState) (wire.DesiredState, error)
	// PutProgram sets one program (by name; nil removes it), leaving the others and the rest of the desired state,
	// and bumps the version; def is used as for PutAgent.
	PutProgram(ctx context.Context, station, name string, spec *wire.ProgramSpec, def wire.DesiredState) (wire.DesiredState, error)
	// PutLogs sets only the full-logs request (nil clears it) and bumps the version; def is used as for PutAgent.
	PutLogs(ctx context.Context, station string, logs *wire.LogRequest, def wire.DesiredState) (wire.DesiredState, error)
	// PutRemoteAccess sets only the remote access request (nil clears it) and bumps the version; def is used as
	// for PutAgent.
	PutRemoteAccess(ctx context.Context, station string, ra *wire.RemoteAccessRequest, def wire.DesiredState) (wire.DesiredState, error)
	// PutClips sets only the clip requests (nil clears them) and bumps the version; def is used as for PutAgent.
	PutClips(ctx context.Context, station string, clips []wire.ClipRequest, def wire.DesiredState) (wire.DesiredState, error)
	PutHeartbeat(ctx context.Context, station string, hb Heartbeat) error
	Heartbeats(ctx context.Context) (map[string]Heartbeat, error)
	PutGateway(ctx context.Context, g Gateway) error
	Gateways(ctx context.Context) ([]Gateway, error)
	Ping(ctx context.Context) error
	Close()
}

// File keeps desired state in a JSON file and heartbeats and gateway status in memory. One replica only.
type File struct {
	path     string
	mu       sync.Mutex
	desired  map[string]wire.DesiredState
	beats    map[string]Heartbeat
	gateways map[string]Gateway
}

type fileState struct {
	Desired wire.DesiredState `json:"desired"`
}

// OpenFile loads the state file if it exists.
func OpenFile(path string) (*File, error) {
	f := &File{path: path, desired: map[string]wire.DesiredState{}, beats: map[string]Heartbeat{}, gateways: map[string]Gateway{}}
	var snap map[string]fileState
	if err := durable.ReadJSON(path, &snap); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	for k, v := range snap {
		f.desired[k] = v.Desired
	}
	return f, nil
}

func (f *File) Desired(_ context.Context, id string) (wire.DesiredState, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ds, ok := f.desired[id]
	return ds, ok, nil
}

func (f *File) AllDesired(context.Context) (map[string]wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]wire.DesiredState, len(f.desired))
	for k, v := range f.desired {
		out[k] = v
	}
	return out, nil
}

func (f *File) PutDesired(_ context.Context, id string, ds wire.DesiredState) (wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.putLocked(id, ds)
}

func (f *File) PutAgent(_ context.Context, id string, agent *wire.AgentRelease, def wire.DesiredState) (wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ds, ok := f.desired[id]
	if !ok {
		ds = def
	}
	ds.Agent = agent
	return f.putLocked(id, ds)
}

func (f *File) PutProgram(_ context.Context, id, name string, spec *wire.ProgramSpec, def wire.DesiredState) (wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ds, ok := f.desired[id]
	if !ok {
		ds = def
	}
	ds.Programs = withProgram(ds.Programs, name, spec)
	return f.putLocked(id, ds)
}

func (f *File) PutLogs(_ context.Context, id string, logs *wire.LogRequest, def wire.DesiredState) (wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ds, ok := f.desired[id]
	if !ok {
		ds = def
	}
	ds.Logs = logs
	return f.putLocked(id, ds)
}

func (f *File) PutRemoteAccess(_ context.Context, id string, ra *wire.RemoteAccessRequest, def wire.DesiredState) (wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ds, ok := f.desired[id]
	if !ok {
		ds = def
	}
	ds.RemoteAccess = ra
	return f.putLocked(id, ds)
}

func (f *File) PutClips(_ context.Context, id string, clips []wire.ClipRequest, def wire.DesiredState) (wire.DesiredState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	ds, ok := f.desired[id]
	if !ok {
		ds = def
	}
	ds.Clips = clips
	return f.putLocked(id, ds)
}

// withProgram returns a copy of ps with the program named name replaced by spec (in place, or appended), or
// removed when spec is nil.
func withProgram(ps []wire.ProgramSpec, name string, spec *wire.ProgramSpec) []wire.ProgramSpec {
	out := make([]wire.ProgramSpec, 0, len(ps)+1)
	done := false
	for _, p := range ps {
		if p.Name != name {
			out = append(out, p)
			continue
		}
		if spec != nil && !done {
			out = append(out, *spec)
		}
		done = true
	}
	if spec != nil && !done {
		out = append(out, *spec)
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (f *File) putLocked(id string, ds wire.DesiredState) (wire.DesiredState, error) {
	ds.StationID = id
	ds.Version = f.desired[id].Version + 1
	f.desired[id] = ds
	snap := make(map[string]fileState, len(f.desired))
	for k, v := range f.desired {
		snap[k] = fileState{Desired: v}
	}
	if err := durable.WriteJSON(f.path, snap); err != nil {
		return wire.DesiredState{}, err
	}
	return ds, nil
}

func (f *File) PutHeartbeat(_ context.Context, id string, hb Heartbeat) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if cur, ok := f.beats[id]; ok && cur.LastSeen.After(hb.LastSeen) {
		return nil // a late report never overwrites a newer one
	}
	f.beats[id] = hb
	return nil
}

func (f *File) Heartbeats(context.Context) (map[string]Heartbeat, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make(map[string]Heartbeat, len(f.beats))
	for k, v := range f.beats {
		out[k] = v
	}
	return out, nil
}

func (f *File) PutGateway(_ context.Context, g Gateway) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if cur, ok := f.gateways[g.ID]; ok && cur.ReceivedAt.After(g.ReceivedAt) {
		return nil
	}
	f.gateways[g.ID] = g
	return nil
}

func (f *File) Gateways(context.Context) ([]Gateway, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]Gateway, 0, len(f.gateways))
	for _, g := range f.gateways {
		out = append(out, g)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func (f *File) Ping(context.Context) error { return nil }
func (f *File) Close()                     {}
