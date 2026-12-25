package health

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/version"
)

// Skew reports services running different platform releases (the KALDERA_RELEASE each reports) once that has lasted
// longer than Grace, so a rolling upgrade does not raise an incident while it is in progress. An image carried
// unchanged into a release reports that release, so only a pod left on an old release counts.
type Skew struct {
	Grace time.Duration
	since time.Time
}

// Incidents returns one incident when versions (service -> platform release) hold more than one release for longer
// than Grace. The reference is the release most services run; services on any other are impacted.
func (k *Skew) Incidents(now time.Time, versions map[string]string) []Incident {
	by := map[string][]string{}
	for svc, v := range versions {
		if v != "" {
			by[v] = append(by[v], svc)
		}
	}
	if len(by) < 2 {
		k.since = time.Time{}
		return nil
	}
	if k.since.IsZero() {
		k.since = now
	}
	if now.Sub(k.since) < k.Grace {
		return nil
	}
	vs := ranked(by)
	in := Incident{
		Root:     Resource{ID: "platform", Kind: "release", Layer: LayerApplications},
		Reason:   fmt.Sprintf("services run %d different platform releases", len(vs)),
		Evidence: []string{fmt.Sprintf("since %s", k.since.Format(time.RFC3339))},
		Impacted: []Resource{},
	}
	for i, v := range vs {
		in.Evidence = append(in.Evidence, fmt.Sprintf("%s: %s", v, strings.Join(by[v], ", ")))
		if i == 0 {
			continue
		}
		for _, svc := range by[v] {
			in.Impacted = append(in.Impacted, Resource{ID: svc, Kind: "service", Layer: LayerApplications})
		}
	}
	return []Incident{in}
}

// ranked orders the values of by, most members first, then the highest value: the first is the platform release.
func ranked(by map[string][]string) []string {
	vs := make([]string, 0, len(by))
	for v, members := range by {
		sort.Strings(members)
		vs = append(vs, v)
	}
	sort.Slice(vs, func(i, j int) bool {
		if len(by[vs[i]]) != len(by[vs[j]]) {
			return len(by[vs[i]]) > len(by[vs[j]])
		}
		return vs[i] > vs[j]
	})
	return vs
}

// Build is what a service last reported on /readyz, /version or in its heartbeat. Answered is false when it did not answer the latest
// read; the other fields then keep its last answer.
type Build struct {
	Release  string    `json:"release"`
	Commit   string    `json:"commit"`
	Inputs   string    `json:"inputs"`
	ReadAt   time.Time `json:"read_at,omitzero"`
	Answered bool      `json:"answered"`
	// Details are what the service adds on /version, such as the assistant's mode and models.
	Details map[string]string `json:"details,omitempty"`
}

// Version states: current runs the platform release's build; carried runs the platform release with an image carried
// forward unchanged from an earlier release (no skew, as for Skew); skewed runs another release.
const (
	VersionCurrent     = "current"
	VersionCarried     = "carried"
	VersionSkewed      = "skewed"
	VersionUnreachable = "unreachable"
	VersionUnknown     = "unknown" // declared in the registry, but health has no address for it and no heartbeat from it
)

type ServiceVersion struct {
	Service string `json:"service"`
	Layer   string `json:"layer"`
	Build
	State string `json:"state"`
}

type VersionsView struct {
	At       time.Time        `json:"at"`
	Release  string           `json:"release"`
	Services []ServiceVersion `json:"services"`
}

// Versions classifies the builds of every service in layers. The platform release is the one Skew takes as its
// reference; the release's own build is the commit most services on it report, so any other commit there is an image
// carried forward. A service in layers without a build was never read: it is unknown.
func Versions(now time.Time, builds map[string]Build, layers map[string]string) VersionsView {
	byRelease := map[string][]string{}
	for svc, b := range builds {
		if b.Answered && b.Release != "" {
			byRelease[b.Release] = append(byRelease[b.Release], svc)
		}
	}
	out := VersionsView{At: now, Services: []ServiceVersion{}}
	if rs := ranked(byRelease); len(rs) > 0 {
		out.Release = rs[0]
	}
	byCommit := map[string][]string{}
	for _, svc := range byRelease[out.Release] {
		byCommit[builds[svc].Commit] = append(byCommit[builds[svc].Commit], svc)
	}
	releaseCommit := ""
	if cs := ranked(byCommit); len(cs) == 1 || len(cs) > 1 && len(byCommit[cs[0]]) > len(byCommit[cs[1]]) {
		releaseCommit = cs[0]
	}
	for svc, b := range builds {
		sv := ServiceVersion{Service: svc, Layer: layers[svc], Build: b}
		switch {
		case !b.Answered || b.Release == "":
			sv.State = VersionUnreachable
		case b.Release != out.Release:
			sv.State = VersionSkewed
		case releaseCommit != "" && b.Commit != releaseCommit:
			sv.State = VersionCarried
		default:
			sv.State = VersionCurrent
		}
		out.Services = append(out.Services, sv)
	}
	for svc, layer := range layers {
		if _, ok := builds[svc]; !ok {
			out.Services = append(out.Services, ServiceVersion{Service: svc, Layer: layer, State: VersionUnknown})
		}
	}
	sort.Slice(out.Services, func(i, j int) bool { return out.Services[i].Service < out.Services[j].Service })
	return out
}

// versionURLs are the services whose /version the collector reads: Wiring.Versions and the lines of VersionsFile.
func (w Wiring) versionURLs() map[string]string {
	out := maps.Clone(w.Versions)
	if out == nil {
		out = map[string]string{}
	}
	if w.VersionsFile == "" {
		return out
	}
	b, err := os.ReadFile(w.VersionsFile)
	if err != nil {
		return out
	}
	for _, line := range strings.Split(string(b), "\n") {
		if k, v, ok := strings.Cut(strings.TrimSpace(line), "="); ok && k != "" && v != "" {
			out[k] = v
		}
	}
	return out
}

// layers is the layer of every service: the registry's declaration, else probed services are data services and the
// rest applications.
func (w Wiring) layers(versions map[string]string) map[string]string {
	out := map[string]string{}
	for name := range versions {
		out[name] = LayerApplications
	}
	for name := range w.Services {
		out[name] = LayerDataServices
	}
	for name, layer := range w.Registered {
		if _, ok := layerOrder[layer]; !ok {
			layer = LayerApplications
		}
		out[name] = layer
	}
	return out
}

// builds reads each service's build: from the /readyz headers of the probed services, and from /version for the rest
// of Wiring.Versions. A service that does not answer keeps its last answer, marked as not answering.
func (c *Collector) builds(ctx context.Context, now time.Time, fromReady map[string]http.Header, versions map[string]string) map[string]Build {
	out := map[string]Build{}
	for name, hdr := range fromReady {
		if r := hdr.Get(version.Header); r != "" {
			out[name] = Build{Release: r, Commit: hdr.Get(version.CommitHeader), ReadAt: now, Answered: true}
		}
	}
	for name, url := range versions {
		if _, ok := out[name]; ok {
			continue
		}
		if info, ok := c.version(ctx, url); ok {
			out[name] = Build{Release: info.Release, Commit: info.Commit, Inputs: info.Inputs, ReadAt: now, Answered: true, Details: info.Details}
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.last == nil {
		c.last = map[string]Build{}
	}
	read := maps.Clone(versions)
	for name := range c.Wiring.Services {
		read[name] = ""
	}
	for name := range read {
		if b, ok := out[name]; ok {
			c.last[name] = b
			continue
		}
		b := c.last[name]
		b.Answered = false
		c.last[name] = b
	}
	all := make(map[string]Build, len(c.last))
	for name, b := range c.last {
		all[name] = b
	}
	return all
}

// heartbeats are the builds the workers' heartbeats report. When they cannot be read, the last ones read are used.
func (c *Collector) heartbeats(ctx context.Context, now time.Time) map[string]Build {
	if c.Heartbeats == nil {
		return nil
	}
	hs, err := c.Heartbeats.List(ctx)
	c.mu.Lock()
	if err == nil {
		c.beats = hs
	}
	hs = slices.Clone(c.beats)
	c.mu.Unlock()
	return heartbeatBuilds(hs, now)
}

func (c *Collector) version(ctx context.Context, url string) (version.Info, bool) {
	var info version.Info
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(url, "/")+"/version", nil)
	if err != nil {
		return info, false
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return info, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 4<<10)).Decode(&info) != nil {
		return info, false
	}
	return info, info.Release != ""
}

// releases is the platform release each answering service reports, for Skew.
func releases(builds map[string]Build) map[string]string {
	out := map[string]string{}
	for name, b := range builds {
		if b.Answered && b.Release != "" {
			out[name] = b.Release
		}
	}
	return out
}
