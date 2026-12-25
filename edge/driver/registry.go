package driver

import (
	"fmt"
	"sort"
	"sync"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Env is what a driver is built from.
type Env struct {
	StationID string
	Channels  []wire.Channel
	// LastSeq is the last sequence number per channel already in the buffer; a driver that numbers its own
	// readings must continue above it.
	LastSeq map[string]uint64
	Config  Config
}

type Factory func(Env) (Driver, error)

var (
	mu        sync.RWMutex
	factories = map[string]Factory{}
)

// Register makes a driver available by name to AGENT_DRIVER. It is meant to be called from an init function;
// registering a name twice panics.
func Register(name string, f Factory) {
	mu.Lock()
	defer mu.Unlock()
	if _, dup := factories[name]; dup {
		panic(fmt.Sprintf("driver: %q registered twice", name))
	}
	factories[name] = f
}

func Lookup(name string) (Factory, bool) {
	mu.RLock()
	defer mu.RUnlock()
	f, ok := factories[name]
	return f, ok
}

func Names() []string {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]string, 0, len(factories))
	for n := range factories {
		out = append(out, n)
	}
	sort.Strings(out)
	return out
}
