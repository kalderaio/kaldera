package fleet

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

const (
	Running   = "running"
	Paused    = "paused"
	Halted    = "halted"
	Completed = "completed"
	Aborted   = "aborted"

	RingPending  = "pending"
	RingUpdating = "updating"
	RingSoaking  = "soaking"
	RingPassed   = "passed"
	RingFailed   = "failed"
)

type RolloutRequest struct {
	// Program names the program to roll out; empty for the agent.
	Program string `json:"program"`
	// Flavor is the agent flavor an agent rollout updates, default standard; only its stations take part.
	Flavor         string   `json:"flavor,omitempty"`
	Version        string   `json:"version"`
	Stations       []string `json:"stations"`
	Canary         []string `json:"canary"`
	Waves          []int    `json:"waves"`
	SoakMinutes    *int     `json:"soak_minutes"`
	TimeoutMinutes *int     `json:"timeout_minutes"`
}

type Ring struct {
	Name      string     `json:"name"`
	Stations  []string   `json:"stations"`
	State     string     `json:"state"`
	StartedAt *time.Time `json:"started_at"`
	PassedAt  *time.Time `json:"passed_at"`
}

type RolloutStation struct {
	StationID   string `json:"station_id"`
	Ring        int    `json:"ring"`
	Platform    string `json:"platform"`
	FromVersion string `json:"from_version"`
	Version     string `json:"version"`
	UpdateState string `json:"update_state"`
	Online      bool   `json:"online"`
	Healthy     bool   `json:"healthy"`
	Passed      bool   `json:"passed"`
	Detail      string `json:"detail"`
}

type Rollout struct {
	Name           string           `json:"name"`
	ID             string           `json:"id"`
	Program        string           `json:"program"`
	Flavor         string           `json:"flavor,omitempty"`
	Version        string           `json:"version"`
	State          string           `json:"state"`
	HaltReason     string           `json:"halt_reason"`
	SoakMinutes    int              `json:"soak_minutes"`
	TimeoutMinutes int              `json:"timeout_minutes"`
	Rings          []Ring           `json:"rings"`
	Stations       []RolloutStation `json:"stations"`
	CreatedAt      time.Time        `json:"created_at"`
	CreatedBy      string           `json:"created_by"`
	UpdatedAt      time.Time        `json:"updated_at"`
	// Track is the controller's own bookkeeping: persisted, not part of the API.
	Track Track `json:"-"`
}

type Track struct {
	// RingClock is when the current ring's timeout started: its start, or the last resume.
	RingClock time.Time            `json:"ring_clock"`
	Stations  map[string]*Progress `json:"stations"`
}

type Progress struct {
	// Entered: the station was given the build at least once, and from_version holds what it ran before.
	Entered bool `json:"entered"`
	// Given: its desired agent names the build for the current attempt.
	Given   bool       `json:"given"`
	OKSince *time.Time `json:"ok_since,omitempty"`
	// Failure is the Since of the failed update that halted the rollout; on resume it becomes IgnoreFailure.
	Failure       *time.Time `json:"failure,omitempty"`
	IgnoreFailure *time.Time `json:"ignore_failure,omitempty"`
	// Restore is set by abort until the station's desired agent is set back.
	Restore bool `json:"restore,omitempty"`
	// From is the program release its desired state named before the rollout reached it; abort sets it back.
	From *wire.ProgramRelease `json:"from,omitempty"`
}

// stored is how a rollout is persisted.
type stored struct {
	Rollout
	Track Track `json:"track"`
}

func (r *Rollout) Active() bool { return r.State == Running || r.State == Paused }

// usesProgram: a program rollout gives that version, or may set a station back to that release.
func (r *Rollout) usesProgram(version, platform string) bool {
	if r.Version == version {
		return true
	}
	for _, p := range r.Track.Stations {
		if p.From != nil && p.From.Version == version && p.From.Platform == platform {
			return true
		}
	}
	return false
}

func (r *Rollout) station(id string) *RolloutStation {
	for i := range r.Stations {
		if r.Stations[i].StationID == id {
			return &r.Stations[i]
		}
	}
	return nil
}

func (r *Rollout) progress(id string) *Progress {
	if r.Track.Stations == nil {
		r.Track.Stations = map[string]*Progress{}
	}
	p := r.Track.Stations[id]
	if p == nil {
		p = &Progress{}
		r.Track.Stations[id] = p
	}
	return p
}

// current is the index of the first ring that has not passed, or len(Rings).
func (r *Rollout) current() int {
	for i, g := range r.Rings {
		if g.State != RingPassed {
			return i
		}
	}
	return len(r.Rings)
}

// Normalize fills in the defaults and checks the request.
func (q *RolloutRequest) Normalize() error {
	if q.Version == "" {
		return errors.New("version is required")
	}
	if q.Program != "" {
		if q.Flavor != "" {
			return errors.New("flavor applies to agent rollouts only")
		}
		if err := release.CheckProgram(q.Program, q.Version, "any"); err != nil {
			return err
		}
	} else {
		q.Flavor = cmp.Or(q.Flavor, release.Standard)
		if err := release.CheckAgent(q.Flavor, q.Version, "any-any"); err != nil {
			return err
		}
	}
	if len(q.Waves) == 0 {
		q.Waves = []int{25, 100}
	}
	prev := 0
	for _, w := range q.Waves {
		if w < 1 || w > 100 || w <= prev {
			return errors.New("waves must be ascending percentages between 1 and 100")
		}
		prev = w
	}
	if prev != 100 {
		return errors.New("the last wave must be 100")
	}
	if q.SoakMinutes == nil {
		v := 30
		q.SoakMinutes = &v
	}
	if q.TimeoutMinutes == nil {
		v := 60
		q.TimeoutMinutes = &v
	}
	if *q.SoakMinutes < 0 {
		return errors.New("soak_minutes must be at least 0")
	}
	if *q.TimeoutMinutes < 5 {
		return errors.New("timeout_minutes must be at least 5")
	}
	return nil
}

// PlanRings splits the stations in scope into the canary ring and the waves. The stations after the canary are
// ordered by the hash of their id, so the same stations land in the same waves every time.
func PlanRings(scope, canary []string, waves []int) ([]Ring, error) {
	in := map[string]bool{}
	for _, s := range scope {
		in[s] = true
	}
	var rings []Ring
	taken := map[string]bool{}
	var can []string
	for _, s := range canary {
		if !in[s] {
			return nil, fmt.Errorf("canary station %s is not in scope", s)
		}
		if !taken[s] {
			taken[s] = true
			can = append(can, s)
		}
	}
	if len(can) > 0 {
		rings = append(rings, Ring{Name: "canary", Stations: can, State: RingPending})
	}
	var rest []string
	seen := map[string]bool{}
	for _, s := range scope {
		if !taken[s] && !seen[s] {
			seen[s] = true
			rest = append(rest, s)
		}
	}
	sort.Slice(rest, func(i, j int) bool {
		hi, hj := stationHash(rest[i]), stationHash(rest[j])
		if hi != hj {
			return hi < hj
		}
		return rest[i] < rest[j]
	})
	done, n := 0, 0
	for _, pct := range waves {
		upto := (len(rest)*pct + 99) / 100
		if upto <= done {
			continue
		}
		n++
		rings = append(rings, Ring{Name: fmt.Sprintf("wave %d", n), Stations: rest[done:upto], State: RingPending})
		done = upto
	}
	if len(rings) == 0 {
		return nil, errors.New("no stations in scope")
	}
	return rings, nil
}

func stationHash(id string) string {
	h := sha256.Sum256([]byte(id))
	return hex.EncodeToString(h[:])
}
