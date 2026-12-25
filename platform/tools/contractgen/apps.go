package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/appmanifest"
)

// App is what an app declared it needs. A check made with a token exchanged for the app passes only for these.
type App struct {
	// Kind is console (built into the console), external (an iframe app with a manifest) or tenant (a service that
	// acts as service:<name>).
	Kind        string   `json:"kind"`
	Source      string   `json:"source"`
	Permissions []string `json:"permissions"`
	// Manifest is a tenant service's whole service.yaml, which dataapi's catalogue serves.
	Manifest *appmanifest.Manifest `json:"manifest,omitempty"`
}

const (
	appsOut   = "platform/internal/authz/apps.json"
	appsTSOut = "console/packages/app-sdk/src/permissions_gen.ts"
)

var (
	appIDRe    = regexp.MustCompile(`^[a-z][a-z0-9-]{1,39}$`)
	tsxAppRe   = regexp.MustCompile(`(?s)defineApp\(\{(.*)\}\)`)
	tsxIDRe    = regexp.MustCompile(`(?m)^\s*id:\s*"([^"]*)"`)
	tsxPermsRe = regexp.MustCompile(`(?m)^\s*permissions:\s*\[([^\]]*)\]`)
	tsxStrRe   = regexp.MustCompile(`"([^"]*)"`)
)

// unknownAppPermissions are the declarations readApps left out because no such permission exists.
var unknownAppPermissions []string

// Registry is apps.json: apps by the id a token is exchanged for, and tenant services by name.
type Registry struct {
	Apps     map[string]App `json:"apps"`
	Services map[string]App `json:"services"`
}

// readApps collects the declarations from every app's own manifest: the permissions array of each console app's
// defineApp (a literal list of strings), each external app's manifest.json and each tenant service's service.yaml.
func readApps(root string, perms map[string]permission) (Registry, error) {
	reg := Registry{Apps: map[string]App{}, Services: map[string]App{}}
	out := reg.Apps
	add := func(id string, a App) error {
		if !appIDRe.MatchString(id) {
			return fmt.Errorf("%s: app id %q is not valid", a.Source, id)
		}
		if prev, ok := out[id]; ok {
			return fmt.Errorf("%s: app id %q is also declared by %s", a.Source, id, prev.Source)
		}
		known := []string{}
		seen := map[string]bool{}
		for _, p := range a.Permissions {
			if seen[p] {
				return fmt.Errorf("%s: %q is declared twice", a.Source, p)
			}
			seen[p] = true
			if _, ok := perms[p]; !ok {
				// Left out, so the app cannot use it, and reported; TestAppsDeclareKnownPermissions fails on it.
				unknownAppPermissions = append(unknownAppPermissions, a.Source+": "+p)
				fmt.Fprintf(os.Stderr, "contractgen: warning: %s declares %q, which is not in contracts/authz/permissions.yaml\n", a.Source, p)
				continue
			}
			known = append(known, p)
		}
		sort.Strings(known)
		a.Permissions = known
		out[id] = a
		return nil
	}

	consoleApps, err := filepath.Glob(filepath.Join(root, "console/apps/*/src/index.tsx"))
	if err != nil {
		return reg, err
	}
	for _, path := range consoleApps {
		rel, _ := filepath.Rel(root, path)
		b, err := os.ReadFile(path)
		if err != nil {
			return reg, err
		}
		id, ps, err := parseConsoleApp(string(b))
		if err != nil {
			return reg, fmt.Errorf("%s: %w", rel, err)
		}
		if err := add(id, App{Kind: "console", Source: filepath.ToSlash(rel), Permissions: ps}); err != nil {
			return reg, err
		}
	}

	manifests, err := filepath.Glob(filepath.Join(root, "console/dev-apps/*/manifest.json"))
	if err != nil {
		return reg, err
	}
	for _, path := range manifests {
		rel, _ := filepath.Rel(root, path)
		b, err := os.ReadFile(path)
		if err != nil {
			return reg, err
		}
		var m struct {
			ID          string   `json:"id"`
			Permissions []string `json:"permissions"`
		}
		if err := json.Unmarshal(b, &m); err != nil {
			return reg, fmt.Errorf("%s: %w", rel, err)
		}
		for _, p := range m.Permissions {
			if q, ok := perms[p]; ok && !q.delegable() {
				return reg, fmt.Errorf("%s: an external app may not declare %s", rel, p)
			}
		}
		if err := add(m.ID, App{Kind: "external", Source: filepath.ToSlash(rel), Permissions: m.Permissions}); err != nil {
			return reg, err
		}
	}

	out = reg.Services
	services, err := filepath.Glob(filepath.Join(root, "services/*/service.yaml"))
	if err != nil {
		return reg, err
	}
	for _, path := range services {
		if strings.HasPrefix(filepath.Base(filepath.Dir(path)), "_") {
			continue // templates
		}
		rel, _ := filepath.Rel(root, path)
		b, err := os.ReadFile(path)
		if err != nil {
			return reg, err
		}
		m, err := appmanifest.Parse(b)
		if err != nil {
			return reg, fmt.Errorf("%s: %w", rel, err)
		}
		if err := add(m.Name, App{Kind: "tenant", Source: filepath.ToSlash(rel), Permissions: m.Permissions, Manifest: &m}); err != nil {
			return reg, err
		}
	}
	return reg, nil
}

// parseConsoleApp reads the id and permissions of the defineApp call in a console app's index.tsx.
func parseConsoleApp(src string) (string, []string, error) {
	m := tsxAppRe.FindStringSubmatch(src)
	if m == nil {
		return "", nil, fmt.Errorf("no defineApp({...})")
	}
	body := m[1]
	ids := tsxIDRe.FindAllStringSubmatch(body, -1)
	if len(ids) == 0 {
		return "", nil, fmt.Errorf("defineApp has no literal id")
	}
	lists := tsxPermsRe.FindAllStringSubmatch(body, -1)
	if len(lists) != 1 {
		return "", nil, fmt.Errorf("defineApp needs exactly one literal permissions: [\"<service>.<resource>.<verb>\", ...]")
	}
	list := lists[0][1]
	if rest := tsxStrRe.ReplaceAllString(list, ""); strings.Trim(rest, " \t\r\n,") != "" {
		return "", nil, fmt.Errorf("permissions must list only string literals")
	}
	var ps []string
	for _, s := range tsxStrRe.FindAllStringSubmatch(list, -1) {
		ps = append(ps, s[1])
	}
	return ids[0][1], ps, nil
}

func appsJSON(apps Registry) ([]byte, error) {
	b, err := json.MarshalIndent(apps, "", "  ")
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

// permissionsTS writes the permission table for the console: what each permission needs, and whether an external
// app may declare it.
func permissionsTS(perms map[string]permission) []byte {
	names := make([]string, 0, len(perms))
	for n := range perms {
		names = append(names, n)
	}
	sort.Strings(names)
	var b bytes.Buffer
	b.WriteString("// Code generated by platform/tools/contractgen from contracts/authz/permissions.yaml. DO NOT EDIT.\n\n")
	b.WriteString("/** What a permission needs: a relation on an object of a type of the authorization model, or only a sign-in. */\n")
	b.WriteString("export interface PermissionInfo {\n")
	b.WriteString("  readonly type?: string;\n  readonly relation?: string;\n  readonly authenticated?: true;\n")
	b.WriteString("  /** False for a permission only first-party apps may declare. */\n  readonly delegable: boolean;\n}\n\n")
	b.WriteString("export const PERMISSION_INFO: Readonly<Record<string, PermissionInfo>> = {\n")
	for _, n := range names {
		p := perms[n]
		var fields []string
		if p.Type != "" {
			fields = append(fields, fmt.Sprintf("type: %q", p.Type))
		}
		if p.Relation != "" {
			fields = append(fields, fmt.Sprintf("relation: %q", p.Relation))
		}
		if p.Authenticated {
			fields = append(fields, "authenticated: true")
		}
		fields = append(fields, fmt.Sprintf("delegable: %t", p.delegable()))
		fmt.Fprintf(&b, "  %q: { %s },\n", n, strings.Join(fields, ", "))
	}
	b.WriteString("};\n\n")
	b.WriteString("/** Every permission name, sorted. */\n")
	b.WriteString("export const PERMISSION_NAMES: readonly string[] = Object.keys(PERMISSION_INFO);\n\n")
	b.WriteString("export const PERMISSIONS: ReadonlySet<string> = new Set(PERMISSION_NAMES);\n")
	return b.Bytes()
}
