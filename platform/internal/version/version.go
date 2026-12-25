// Package version says what a service runs. The image carries its source, set at build time:
//
//	go build -ldflags "-X github.com/openkaldera/kaldera/platform/internal/version.Commit=<sha> \
//	  -X github.com/openkaldera/kaldera/platform/internal/version.Inputs=sha256:<hash of the build inputs>"
//
// The platform release comes from the pod: the release's kustomize component sets KALDERA_RELEASE on every workload,
// so an image carried unchanged into a later release reports that release. Unset, the release is 0.0.0-dev; an unset
// Commit falls back to the VCS revision Go records in the binary.
package version

import (
	"os"
	"runtime/debug"
	"sync"
)

var (
	Commit = ""
	Inputs = ""
)

// Header and CommitHeader carry the release and commit on /readyz and /version responses.
const (
	Header       = "Kaldera-Release"
	CommitHeader = "Kaldera-Commit"
)

// Info is what GET /version answers.
type Info struct {
	Release string `json:"release"`
	Commit  string `json:"commit"`
	Inputs  string `json:"inputs"`
	// Details are a service's own facts for the health versions view, such as the assistant's mode; never secrets.
	Details map[string]string `json:"details,omitempty"`
}

var vcs = sync.OnceValue(func() string {
	if bi, ok := debug.ReadBuildInfo(); ok {
		for _, s := range bi.Settings {
			if s.Key == "vcs.revision" {
				return s.Value
			}
		}
	}
	return ""
})

// Release is the platform release this pod belongs to.
func Release() string {
	if r := os.Getenv("KALDERA_RELEASE"); r != "" {
		return r
	}
	return "0.0.0-dev"
}

// Get returns the release, and the commit and inputs hash this binary was built from.
func Get() Info {
	c := Commit
	if c == "" {
		c = vcs()
	}
	return Info{Release: Release(), Commit: c, Inputs: Inputs}
}
