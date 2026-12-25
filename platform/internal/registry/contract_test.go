package registry

import (
	"os"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"gopkg.in/yaml.v3"
)

// The OpenAPI contract and the router must agree, in both directions. A route without a documented
// operation, or a documented operation without a route, fails the build.
func TestOpenAPIContractMatchesRoutes(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/openapi/registry.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths map[string]map[string]struct {
			OperationID string `yaml:"operationId"`
			XPermission string `yaml:"x-permission"`
		} `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("contract does not parse: %v", err)
	}

	routes := (&API{}).Routes()
	documented := map[string]bool{}
	for path, ops := range spec.Paths {
		for method, op := range ops {
			key := strings.ToUpper(method) + " " + path
			documented[key] = true
			if op.OperationID == "" {
				t.Errorf("%s has no operationId", key)
			}
		}
	}
	routed := map[string]bool{}
	for _, r := range routes {
		key := r.Method + " " + r.Path
		routed[key] = true
		if !documented[key] {
			t.Errorf("route %s is not in the contract", key)
		}
		op := spec.Paths[r.Path][strings.ToLower(r.Method)]
		if op.XPermission != r.Permission {
			t.Errorf("route %s checks %s but the contract says %q", key, r.Permission, op.XPermission)
		}
		if _, ok := authz.Permissions[r.Permission]; !ok {
			t.Errorf("route %s checks %s, which is not in the permissions table", key, r.Permission)
		}
	}
	for key := range documented {
		if !routed[key] {
			t.Errorf("contract documents %s but no route serves it", key)
		}
	}
}
