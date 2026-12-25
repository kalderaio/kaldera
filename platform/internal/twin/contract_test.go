package twin

import (
	"net/http"
	"os"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// The OpenAPI contract and the router agree in both directions, with the permission each operation needs.
func TestOpenAPIContractMatchesRoutes(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/openapi/twin.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths map[string]map[string]yaml.Node `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("contract does not parse: %v", err)
	}
	ops := map[string]string{}
	for path, methods := range spec.Paths {
		for method, node := range methods {
			if method == "parameters" {
				continue
			}
			var op struct {
				OperationID string `yaml:"operationId"`
				XPermission string `yaml:"x-permission"`
			}
			if err := node.Decode(&op); err != nil {
				t.Fatal(err)
			}
			if op.OperationID == "" {
				t.Errorf("%s %s has no operationId", method, path)
			}
			ops[strings.ToUpper(method)+" "+path] = op.XPermission
		}
	}
	table := permissionRoutes(t)
	routed := map[string]bool{}
	for _, r := range (&Service{}).Routes(http.NewServeMux()) {
		key := r.Method + " " + r.Path
		routed[key] = true
		perm, ok := ops[key]
		if !ok {
			t.Errorf("route %s is not in the contract", key)
		}
		if perm != r.Permission {
			t.Errorf("route %s checks %s but the contract says %q", key, r.Permission, perm)
		}
		if _, ok := authz.Permissions[r.Permission]; !ok {
			t.Errorf("route %s checks %s, which is not in the permissions table", key, r.Permission)
		}
		if !strings.Contains(strings.Join(table[r.Permission], " "), key) {
			t.Errorf("the permissions table does not list %s under %s", key, r.Permission)
		}
	}
	for key := range ops {
		if !routed[key] {
			t.Errorf("contract documents %s but no route serves it", key)
		}
	}
	// Every per-object permission the scoped routes list exists and lists only routes that are served.
	for _, perm := range scopedPermissions {
		if _, ok := authz.Permissions[perm]; !ok {
			t.Errorf("%s is not in the permissions table", perm)
		}
		for _, r := range table[perm] {
			if !routed[r] {
				t.Errorf("%s lists %s, which no route serves", perm, r)
			}
		}
	}
}

func permissionRoutes(t *testing.T) map[string][]string {
	raw, err := os.ReadFile("../../../contracts/authz/permissions.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		Permissions map[string]struct{ Routes []string } `yaml:"permissions"`
	}
	if err := yaml.Unmarshal(raw, &table); err != nil {
		t.Fatal(err)
	}
	out := map[string][]string{}
	for k, v := range table.Permissions {
		out[k] = v.Routes
	}
	return out
}
