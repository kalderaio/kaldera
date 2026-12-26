// Command contractgen generates the resource-name helpers and the permissions table from the contracts:
//
//	contracts/resources.yaml          -> contracts/go/resname/types_gen.go, console/packages/sdk/src/resname.ts
//	contracts/authz/permissions.yaml  -> platform/internal/authz/permissions.json,
//	                                     console/packages/app-sdk/src/permissions_gen.ts
//	the apps' own declarations        -> platform/internal/authz/apps.json (see apps.go)
//	contracts/openapi/*.yaml          -> checked: x-step-up marks only changes guarded by a known permission
//	contracts/assistant/tools.yaml    -> platform/internal/assistant/tools_gen.json and
//	                                     console/apps/assistant/src/contract_gen.ts (see tools.go)
//	contracts/openapi/*.yaml          -> platform/internal/audittrail/actions_gen.json and
//	                                     platform/sdk/python/kaldera/service/actions_gen.py (see audit.go)
//	contracts/errors.yaml             -> platform/internal/apierr/codes_gen.go, console/packages/ui/src/errors_gen.ts
//	                                     and docs/operations/errors.md with its translation (see errors.go)
//
// Both are checked against the authorization model (platform/internal/authz/model.json, produced from model.fga
// by scripts/tools/authz-model.sh). With -check it writes nothing and fails when a generated file is out of date.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"go/format"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

type resourceType struct {
	Type    string    `yaml:"type"`
	Service string    `yaml:"service"`
	Pattern string    `yaml:"pattern"`
	Parent  stringSet `yaml:"parent"`
	Authz   string    `yaml:"authz"`
	AuthzID string    `yaml:"authz_id"`
}

// stringSet reads a YAML string or list of strings.
type stringSet []string

func (s *stringSet) UnmarshalYAML(n *yaml.Node) error {
	if n.Kind == yaml.ScalarNode {
		*s = []string{n.Value}
		return nil
	}
	var l []string
	if err := n.Decode(&l); err != nil {
		return err
	}
	*s = l
	return nil
}

type resources struct {
	Domain string         `yaml:"domain"`
	Types  []resourceType `yaml:"types"`
}

type permission struct {
	Type          string `yaml:"type" json:"type,omitempty"`
	Relation      string `yaml:"relation" json:"relation,omitempty"`
	Authenticated bool   `yaml:"authenticated" json:"authenticated,omitempty"`
	// Delegable is false for a permission an external app may never declare; absent means true.
	Delegable *bool    `yaml:"delegable" json:"delegable,omitempty"`
	Routes    []string `yaml:"routes" json:"-"`
}

func (p permission) delegable() bool { return p.Delegable == nil || *p.Delegable }

// Outputs are relative to the repository root.
const (
	goOut   = "contracts/go/resname/types_gen.go"
	tsOut   = "console/packages/sdk/src/resname.ts"
	permOut = "platform/internal/authz/permissions.json"
	model   = "platform/internal/authz/model.json"
)

func main() {
	root := flag.String("root", ".", "repository root")
	check := flag.Bool("check", false, "fail if a generated file is out of date instead of writing it")
	flag.Parse()
	files, err := Generate(*root)
	if err != nil {
		fmt.Fprintln(os.Stderr, "contractgen:", err)
		os.Exit(1)
	}
	stale := false
	for _, p := range sortedKeys(files) {
		path := filepath.Join(*root, p)
		if *check {
			old, _ := os.ReadFile(path)
			if !bytes.Equal(old, files[p]) {
				fmt.Fprintf(os.Stderr, "contractgen: %s is out of date; run go generate ./... in contracts/go/resname\n", p)
				stale = true
			}
			continue
		}
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			fmt.Fprintln(os.Stderr, "contractgen:", err)
			os.Exit(1)
		}
		if err := os.WriteFile(path, files[p], 0o644); err != nil {
			fmt.Fprintln(os.Stderr, "contractgen:", err)
			os.Exit(1)
		}
	}
	if stale {
		os.Exit(1)
	}
}

// Generate returns every generated file's content by its path under root.
func Generate(root string) (map[string][]byte, error) {
	var res resources
	if err := readYAML(filepath.Join(root, "contracts/resources.yaml"), &res); err != nil {
		return nil, err
	}
	var perms struct {
		Permissions map[string]permission `yaml:"permissions"`
	}
	if err := readYAML(filepath.Join(root, "contracts/authz/permissions.yaml"), &perms); err != nil {
		return nil, err
	}
	relations, err := modelRelations(filepath.Join(root, model))
	if err != nil {
		return nil, err
	}
	if res.Domain != "openkaldera.org" {
		return nil, fmt.Errorf("resources.yaml: domain must be openkaldera.org")
	}
	if err := checkTypes(res.Types, relations); err != nil {
		return nil, err
	}
	if err := checkPermissions(perms.Permissions, relations); err != nil {
		return nil, err
	}
	ops, err := readOperations(root)
	if err != nil {
		return nil, err
	}
	if err := checkStepUp(ops, perms.Permissions); err != nil {
		return nil, err
	}
	for name, p := range perms.Permissions {
		if p.delegable() {
			p.Delegable = nil
			perms.Permissions[name] = p
		}
	}
	goSrc, err := goFile(res.Types)
	if err != nil {
		return nil, err
	}
	permJSON, err := json.MarshalIndent(perms.Permissions, "", "  ")
	if err != nil {
		return nil, err
	}
	apps, err := readApps(root, perms.Permissions)
	if err != nil {
		return nil, err
	}
	appJSON, err := appsJSON(apps)
	if err != nil {
		return nil, err
	}
	assistant, err := assistantCatalogue(root, ops, perms.Permissions, apps)
	if err != nil {
		return nil, err
	}
	out := map[string][]byte{
		goOut:     goSrc,
		tsOut:     tsFile(res.Types),
		permOut:   append(permJSON, '\n'),
		appsOut:   appJSON,
		appsTSOut: permissionsTS(perms.Permissions),
	}
	audit, err := auditFiles(root, ops)
	if err != nil {
		return nil, err
	}
	refusals, err := errorFiles(root)
	if err != nil {
		return nil, err
	}
	for _, files := range []map[string][]byte{assistant, audit, refusals} {
		for p, b := range files {
			out[p] = b
		}
	}
	return out, nil
}

func readYAML(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	dec := yaml.NewDecoder(bytes.NewReader(b))
	dec.KnownFields(true)
	if err := dec.Decode(v); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

// modelRelations reads the relations of every type in the model.
func modelRelations(path string) (map[string]map[string]bool, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("%w (run scripts/tools/authz-model.sh)", err)
	}
	var m struct {
		TypeDefinitions []struct {
			Type      string                     `json:"type"`
			Relations map[string]json.RawMessage `json:"relations"`
		} `json:"type_definitions"`
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	out := map[string]map[string]bool{}
	for _, td := range m.TypeDefinitions {
		out[td.Type] = map[string]bool{}
		for r := range td.Relations {
			out[td.Type][r] = true
		}
	}
	return out, nil
}

var (
	typeNameRe = regexp.MustCompile(`^[a-z][a-z_]*$`)
	segmentRe  = regexp.MustCompile(`^([a-z][A-Za-z]*|\{[a-z][a-z_]*\})$`)
	permRe     = regexp.MustCompile(`^[a-z]+\.[a-z][A-Za-z]*\.[a-z][A-Za-z]*$`)
)

func checkTypes(types []resourceType, relations map[string]map[string]bool) error {
	seen := map[string]bool{}
	patterns := map[string]bool{}
	for _, t := range types {
		seen[t.Type] = true
	}
	for _, t := range types {
		if !typeNameRe.MatchString(t.Type) || t.Service == "" || t.Pattern == "" {
			return fmt.Errorf("resources.yaml: type %q needs a snake_case name, a service and a pattern", t.Type)
		}
		key := t.Service + "/" + shape(t.Pattern)
		if patterns[key] {
			return fmt.Errorf("resources.yaml: %s: another %s type has the same pattern shape", t.Type, t.Service)
		}
		patterns[key] = true
		vars := map[string]bool{}
		for _, s := range strings.Split(t.Pattern, "/") {
			if !segmentRe.MatchString(s) {
				return fmt.Errorf("resources.yaml: %s: bad pattern segment %q", t.Type, s)
			}
			if s[0] == '{' {
				vars[s] = true
			}
		}
		for _, p := range t.Parent {
			if !seen[p] {
				return fmt.Errorf("resources.yaml: %s: unknown parent %q", t.Type, p)
			}
		}
		if t.Authz != "" && relations[t.Authz] == nil {
			return fmt.Errorf("resources.yaml: %s: authz type %q is not in the model", t.Type, t.Authz)
		}
		if t.AuthzID != "" {
			for _, v := range regexp.MustCompile(`\{[a-z_]+\}`).FindAllString(t.AuthzID, -1) {
				if !vars[v] {
					return fmt.Errorf("resources.yaml: %s: authz_id uses %s, which is not in the pattern", t.Type, v)
				}
			}
		} else if t.Authz != "" && len(vars) == 0 {
			return fmt.Errorf("resources.yaml: %s: a pattern without ids needs an authz_id", t.Type)
		}
	}
	return nil
}

// shape replaces a pattern's variables, so two patterns that would parse the same names compare equal.
func shape(p string) string {
	segs := strings.Split(p, "/")
	for i, s := range segs {
		if s[0] == '{' {
			segs[i] = "*"
		}
	}
	return strings.Join(segs, "/")
}

func checkPermissions(perms map[string]permission, relations map[string]map[string]bool) error {
	var errs []error
	for name, p := range perms {
		switch {
		case !permRe.MatchString(name):
			errs = append(errs, fmt.Errorf("permission %q is not <service>.<resource>.<verb>", name))
		case len(p.Routes) == 0:
			errs = append(errs, fmt.Errorf("permission %s lists no routes", name))
		case p.Authenticated:
			if p.Type != "" || p.Relation != "" {
				errs = append(errs, fmt.Errorf("permission %s: authenticated takes no type or relation", name))
			}
		case p.Relation == "self":
			if relations[p.Type] == nil {
				errs = append(errs, fmt.Errorf("permission %s: unknown type %q", name, p.Type))
			}
		case p.Type == "*":
			found := false
			for _, rs := range relations {
				found = found || rs[p.Relation]
			}
			if !found {
				errs = append(errs, fmt.Errorf("permission %s: no type has relation %q", name, p.Relation))
			}
		case relations[p.Type] == nil || !relations[p.Type][p.Relation]:
			errs = append(errs, fmt.Errorf("permission %s: %s#%s is not in the model", name, p.Type, p.Relation))
		}
	}
	sort.Slice(errs, func(i, j int) bool { return errs[i].Error() < errs[j].Error() })
	return errors.Join(errs...)
}

func goFile(types []resourceType) ([]byte, error) {
	var b bytes.Buffer
	b.WriteString("// Code generated by platform/tools/contractgen from contracts/resources.yaml. DO NOT EDIT.\n\npackage resname\n\n")
	b.WriteString("// Types lists every resource type.\nvar Types = []Type{\n")
	for _, t := range types {
		fmt.Fprintf(&b, "\t{Name: %q, Service: %q, Pattern: %q, Parents: %#v, Authz: %q, AuthzID: %q},\n",
			t.Type, t.Service, t.Pattern, []string(t.Parent), t.Authz, t.AuthzID)
	}
	b.WriteString("}\n")
	return format.Source(b.Bytes())
}

func tsFile(types []resourceType) []byte {
	var b bytes.Buffer
	b.WriteString("// Code generated by platform/tools/contractgen from contracts/resources.yaml. DO NOT EDIT.\n")
	b.WriteString("// Full resource names, //<service>.openkaldera.org/<collection>/<id>…, and their authorization objects.\n\n")
	b.WriteString("export interface ResourceType {\n  name: string;\n  service: string;\n  pattern: string;\n  parents: string[];\n  authz: string;\n  authzId: string;\n}\n\n")
	b.WriteString("export const RESOURCE_TYPES: readonly ResourceType[] = [\n")
	for _, t := range types {
		parents, _ := json.Marshal(nonNil(t.Parent))
		fmt.Fprintf(&b, "  { name: %q, service: %q, pattern: %q, parents: %s, authz: %q, authzId: %q },\n",
			t.Type, t.Service, t.Pattern, strings.ReplaceAll(string(parents), ",", ", "), t.Authz, t.AuthzID)
	}
	b.WriteString("];\n")
	b.WriteString(tsHelpers)
	return b.Bytes()
}

func nonNil(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

const tsHelpers = `
export const DOMAIN = "openkaldera.org";

export interface ResourceName {
  type: ResourceType;
  /** The pattern's ids in order. */
  ids: string[];
}

const byName = new Map(RESOURCE_TYPES.map((t) => [t.name, t]));
const isVar = (s: string) => s.length > 2 && s.startsWith("{") && s.endsWith("}");
const badId = /[/:#*?\s]/;

function checkId(id: string): void {
  if (id === "" || id.length > 200 || badId.test(id)) throw new Error(` + "`resname: bad id ${JSON.stringify(id)}`" + `);
}

/** The full name of a resource of type ` + "`type`" + ` with the pattern's ids in order. */
export function buildName(type: string, ...ids: string[]): string {
  const t = byName.get(type);
  if (!t) throw new Error(` + "`resname: unknown resource type ${type}`" + `);
  const segs = t.pattern.split("/");
  const want = segs.filter(isVar).length;
  if (ids.length !== want) throw new Error(` + "`resname: ${type} needs ${want} ids`" + `);
  let next = 0;
  const out = segs.map((s) => {
    if (!isVar(s)) return s;
    const id = ids[next++]!;
    checkId(id);
    return id;
  });
  return ` + "`//${t.service}.${DOMAIN}/${out.join(\"/\")}`" + `;
}

/** Parses a full name; undefined when it names no known resource. */
export function parseName(name: string): ResourceName | undefined {
  const m = /^\/\/([a-z]+)\.openkaldera\.org\/(.+)$/.exec(name);
  if (!m) return undefined;
  const segs = m[2]!.split("/");
  for (const t of RESOURCE_TYPES) {
    if (t.service !== m[1]) continue;
    const pat = t.pattern.split("/");
    if (pat.length !== segs.length) continue;
    const ids: string[] = [];
    const ok = pat.every((p, i) => {
      const s = segs[i]!;
      if (!isVar(p)) return p === s;
      if (s === "" || s.length > 200 || badId.test(s)) return false;
      ids.push(s);
      return true;
    });
    if (ok) return { type: t, ids };
  }
  return undefined;
}

/** The value of the pattern variable ` + "`key`" + ` (such as "station") in a parsed name. */
export function nameId(n: ResourceName, key: string): string | undefined {
  const vars = n.type.pattern.split("/").filter(isVar);
  const i = vars.indexOf(` + "`{${key}}`" + `);
  return i < 0 ? undefined : n.ids[i];
}

/** The resource's object in the authorization model, such as "station:ST01"; undefined when it has none. */
export function authzObject(name: string): string | undefined {
  const n = parseName(name);
  if (!n || !n.type.authz) return undefined;
  if (!n.type.authzId) return ` + "`${n.type.authz}:${n.ids[n.ids.length - 1]}`" + `;
  const id = n.type.authzId.replace(/\{([a-z_]+)\}/g, (_, k: string) => nameId(n, k) ?? "");
  return ` + "`${n.type.authz}:${id}`" + `;
}

export const PLATFORM_NAME = buildName("platform");
`

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}
