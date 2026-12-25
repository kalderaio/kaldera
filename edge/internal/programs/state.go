package programs

import (
	"errors"
	"io/fs"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

const stateName = "state.json"

// blockedRelease is never installed again automatically; a different release (version or hash) is.
type blockedRelease struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	SHA256  string `json:"sha256"`
}

// trial is a version that runs but is not confirmed yet. Exits counts exits the agent did not ask for.
type trial struct {
	Version string    `json:"version"`
	Exits   int       `json:"exits"`
	Started time.Time `json:"started"`
	// Failed: a first install used up its exits with nothing to roll back to; it keeps restarting with backoff.
	Failed bool `json:"failed,omitempty"`
}

type program struct {
	Desired   bool              `json:"desired"`
	Config    map[string]string `json:"config,omitempty"`
	Current   string            `json:"current,omitempty"`
	Previous  string            `json:"previous,omitempty"`
	Installed map[string]string `json:"installed,omitempty"` // version → sha256 of the bundle it came from
	Trial     *trial            `json:"trial,omitempty"`
	Target    string            `json:"target,omitempty"`
	Update    string            `json:"update,omitempty"`
	Detail    string            `json:"detail,omitempty"`
	Since     time.Time         `json:"since,omitzero"`
}

type state struct {
	Programs map[string]*program `json:"programs"`
	Blocked  []blockedRelease    `json:"blocked,omitempty"`
}

func (s *state) blocked(name, version, sha string) bool {
	for _, b := range s.Blocked {
		if b.Name == name && b.Version == version && strings.EqualFold(b.SHA256, sha) {
			return true
		}
	}
	return false
}

func (s *state) block(name, version, sha string) {
	if !s.blocked(name, version, sha) {
		s.Blocked = append(s.Blocked, blockedRelease{Name: name, Version: version, SHA256: strings.ToLower(sha)})
	}
}

func loadState(path string) (state, error) {
	st := state{}
	err := durable.ReadJSON(path, &st)
	if errors.Is(err, fs.ErrNotExist) {
		err = nil
	}
	if st.Programs == nil {
		st.Programs = map[string]*program{}
	}
	for _, p := range st.Programs {
		if p.Installed == nil {
			p.Installed = map[string]string{}
		}
		if p.Update == StateDownloading {
			p.Update, p.Detail = StateFailed, "interrupted by an agent restart"
		}
	}
	return st, err
}
