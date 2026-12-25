package access

import (
	"encoding/json"
	"fmt"
	"os"
	"regexp"
	"strings"
)

// Target is what a grant opens. Every target is reached as Principal and signed by the same role for now.
type Target struct {
	Name  string   `json:"name"`
	ID    string   `json:"id"`
	Label string   `json:"label"`
	Hosts []string `json:"hosts"`
	// Domains the target's servers are named under: the host CA is trusted for *.<domain> and the hosts only.
	Domains []string `json:"domains,omitempty"`
	Note    string   `json:"note,omitempty"`
}

// KnownHostsPatterns is the host pattern list of the target's @cert-authority line; "*" only when it names neither
// hosts nor domains.
func (t Target) KnownHostsPatterns() string {
	var ps []string
	for _, d := range t.Domains {
		ps = append(ps, "*."+d)
	}
	for _, h := range t.Hosts {
		covered := false
		for _, d := range t.Domains {
			covered = covered || strings.HasSuffix(h, "."+d)
		}
		if !covered {
			ps = append(ps, h)
		}
	}
	if len(ps) == 0 {
		return "*"
	}
	return strings.Join(ps, ",")
}

const DefaultTarget = "platform-servers"

var (
	targetIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,62}$`)
	hostRe     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$`)
)

// LoadTargets reads a JSON array of targets from path, or, with no path, the platform servers alone with the hosts
// and domains given (comma-separated).
func LoadTargets(path, hosts, domains string) ([]Target, error) {
	var ts []Target
	if path != "" {
		b, err := os.ReadFile(path)
		if err != nil {
			return nil, err
		}
		if err := json.Unmarshal(b, &ts); err != nil {
			return nil, fmt.Errorf("access: parse %s: %w", path, err)
		}
	} else {
		ts = []Target{{ID: DefaultTarget, Label: "Platform servers", Hosts: list(hosts), Domains: list(domains)}}
	}
	seen := map[string]bool{}
	for i, t := range ts {
		if !targetIDRe.MatchString(t.ID) || seen[t.ID] {
			return nil, fmt.Errorf("access: target id %q must be unique, 2 to 63 of a-z, 0-9 and dash", t.ID)
		}
		seen[t.ID] = true
		ts[i].Name = targetName(t.ID)
		if t.Label == "" {
			ts[i].Label = t.ID
		}
		if t.Hosts == nil {
			ts[i].Hosts = []string{}
		}
		for _, h := range append(t.Hosts, t.Domains...) {
			if !hostRe.MatchString(h) {
				return nil, fmt.Errorf("access: target %s: bad host or domain %q", t.ID, h)
			}
		}
	}
	if len(ts) == 0 {
		return nil, fmt.Errorf("access: no targets")
	}
	return ts, nil
}

func list(csv string) []string {
	out := []string{}
	for _, v := range strings.Split(csv, ",") {
		if v = strings.TrimSpace(v); v != "" {
			out = append(out, v)
		}
	}
	return out
}
