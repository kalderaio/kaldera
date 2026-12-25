package sitedata

import (
	"os"
	"slices"
	"sort"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// Each field a bundle carries is a field of its service's contract, and each route a bundle writes through is in
// the contract, so a renamed field or route breaks this test rather than an import.
func TestCollectionsMatchTheContracts(t *testing.T) {
	props := map[string]map[string]bool{}
	routes := map[string]map[string]bool{}
	load := func(svc string) {
		if props[svc] != nil {
			return
		}
		raw, err := os.ReadFile("../../../contracts/openapi/" + svc + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		var doc map[string]any
		if err := yaml.Unmarshal(raw, &doc); err != nil {
			t.Fatal(err)
		}
		props[svc], routes[svc] = map[string]bool{}, map[string]bool{}
		var visit func(v any)
		visit = func(v any) {
			switch x := v.(type) {
			case map[string]any:
				if p, ok := x["properties"].(map[string]any); ok {
					for k := range p {
						props[svc][k] = true
					}
				}
				for _, c := range x {
					visit(c)
				}
			case []any:
				for _, c := range x {
					visit(c)
				}
			}
		}
		visit(doc)
		for p, ops := range doc["paths"].(map[string]any) {
			for m := range ops.(map[string]any) {
				routes[svc][strings.ToUpper(m)+" "+p] = true
			}
		}
	}
	names := make([]string, 0, len(collections))
	for n := range collections {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		c := collections[n]
		load(c.Service)
		for _, f := range slices.Concat(c.Fields, c.Restricted) {
			if !props[c.Service][f] {
				t.Errorf("%s: %s is not a field in contracts/openapi/%s.yaml", n, f, c.Service)
			}
		}
		rs := []string{c.Create, c.Update}
		if c.Batch != nil {
			rs = append(rs, c.Batch.Route)
		}
		if c.Lister == nil {
			rs = append(rs, "GET "+c.List)
		}
		for _, s := range c.Subs {
			rs = append(rs, s.Route)
		}
		for _, r := range rs {
			if r == "" {
				continue
			}
			r = strings.NewReplacer("{key}", "{x}").Replace(r)
			if !slices.ContainsFunc(keys(routes[c.Service]), func(have string) bool { return sameRoute(have, r) }) {
				t.Errorf("%s: %s is not a route in contracts/openapi/%s.yaml", n, r, c.Service)
			}
		}
	}
}

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	return out
}

// sameRoute compares routes with any parameter names: "PUT /v1/rivers/{id}" matches "PUT /v1/rivers/{river}".
func sameRoute(a, b string) bool {
	as, bs := strings.Split(a, "/"), strings.Split(b, "/")
	if len(as) != len(bs) {
		return false
	}
	for i := range as {
		if as[i] != bs[i] && !(strings.HasPrefix(as[i], "{") && strings.HasPrefix(bs[i], "{")) {
			return false
		}
	}
	return true
}
