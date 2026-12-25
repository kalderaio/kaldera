package broadcast

import (
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// The OpenAPI contract and the router agree in both directions, with the permission each operation needs; the
// public operations (providers' signed callbacks) are the ones the contract marks security: [].
func TestOpenAPIContractMatchesRoutes(t *testing.T) {
	raw, err := os.ReadFile("../../../contracts/openapi/broadcast.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var spec struct {
		Paths map[string]map[string]yaml.Node `yaml:"paths"`
	}
	if err := yaml.Unmarshal(raw, &spec); err != nil {
		t.Fatalf("contract does not parse: %v", err)
	}
	type operation struct {
		OperationID string                 `yaml:"operationId"`
		XPermission string                 `yaml:"x-permission"`
		Security    *[]map[string][]string `yaml:"security"`
	}
	ops := map[string]operation{}
	for path, methods := range spec.Paths {
		for method, node := range methods {
			if method == "parameters" {
				continue
			}
			var op operation
			if err := node.Decode(&op); err != nil {
				t.Fatal(err)
			}
			key := strings.ToUpper(method) + " " + path
			ops[key] = op
			if op.OperationID == "" {
				t.Errorf("%s has no operationId", key)
			}
		}
	}
	routed := map[string]bool{}
	for _, r := range (&Service{}).Routes(http.NewServeMux()) {
		key := r.Method + " " + r.Path
		routed[key] = true
		op, ok := ops[key]
		if !ok {
			t.Errorf("route %s is not in the contract", key)
			continue
		}
		if r.Permission == "" {
			if op.Security == nil || len(*op.Security) != 0 || op.XPermission != "" {
				t.Errorf("public route %s must be security: [] without x-permission in the contract", key)
			}
			continue
		}
		if op.XPermission != r.Permission {
			t.Errorf("route %s checks %s but the contract says %q", key, r.Permission, op.XPermission)
		}
		if _, ok := authz.Permissions[r.Permission]; !ok {
			t.Errorf("route %s checks %s, which is not in the permissions table", key, r.Permission)
		}
		if !slices.Contains(routesOf(t, r.Permission), key) {
			t.Errorf("the permissions table does not list %s under %s", key, r.Permission)
		}
	}
	for key := range ops {
		if !routed[key] {
			t.Errorf("contract documents %s but no route serves it", key)
		}
	}
}

func routesOf(t *testing.T, permission string) []string {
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
	return table.Permissions[permission].Routes
}
