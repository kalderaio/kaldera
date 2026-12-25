package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"gopkg.in/yaml.v3"
)

// The assistant's tool catalogue: contracts/assistant/tools.yaml, resolved against the OpenAPI contracts.
const (
	toolsIn   = "contracts/assistant/tools.yaml"
	toolsOut  = "platform/internal/assistant/tools_gen.json"
	blocksOut = "console/apps/assistant/src/contract_gen.ts"
	// The assistant's own contract: its block schemas are the view tools' inputs and the console's types.
	assistantContract = "assistant"
)

type toolsSpec struct {
	App          string                    `yaml:"app"`
	AlsoDeclared []string                  `yaml:"also_declared"`
	Profiles     map[string]map[string]int `yaml:"profiles"`
	Text         map[string]int            `yaml:"text"`
	Deny         []string                  `yaml:"deny"`
	Read         []readEntry               `yaml:"read"`
	Views        []viewEntry               `yaml:"views"`
	Drafts       []draftEntry              `yaml:"drafts"`
}

type readEntry struct {
	Op        string         `yaml:"op"`
	Profile   string         `yaml:"profile"`
	Cite      string         `yaml:"cite"`
	Items     string         `yaml:"items"`
	ItemCite  string         `yaml:"item_cite"`
	Untrusted []string       `yaml:"untrusted"`
	Drop      []string       `yaml:"drop"`
	Clamp     map[string]int `yaml:"clamp"`
	// Description replaces the operation's summary for the model.
	Description string `yaml:"description"`
}

type viewEntry struct {
	Name        string `yaml:"name"`
	Block       string `yaml:"block"`
	Description string `yaml:"description"`
	// Use is a console route a person's click on the block opens, filled from the block's fields.
	Use string `yaml:"use"`
}

type draftEntry struct {
	Kind   string `yaml:"kind"`
	By     string `yaml:"by"`
	Create string `yaml:"create"`
	Update string `yaml:"update"`
	Schema string `yaml:"schema"`
	Open   string `yaml:"open"`
	// Saved is the console route of the owning app's saved draft.
	Saved string `yaml:"saved"`
}

// draftOps are the only routes a draft may be saved through, by kind: create and update, never submit, approve,
// sign, publish or send. draftSchemaOnly are routes whose request schema a draft follows but that are never
// called, because they write a real record.
var (
	draftOps = map[string]string{
		"aviation.createNotice": "vona", "aviation.updateNotice": "vona",
		"broadcast.createBroadcast": "broadcast", "broadcast.updateBroadcast": "broadcast",
		"events.createAssessment": "assessment", "events.updateAssessment": "assessment",
		"obslog.createReport": "obslog_report", "obslog.updateReport": "obslog_report",
	}
	draftSchemaOnly = map[string]string{"obslog.createEntry": "obslog_entry"}
)

// Never in the catalogue whatever tools.yaml says: raw samples, contacts and recipients, settings documents, and
// the identity, access, fleet, log, live and archive services.
var (
	forbiddenContracts = map[string]bool{"iam": true, "access": true, "fleet": true, "logs": true, "live": true, "wavearchive": true, assistantContract: true}
	forbiddenSegments  = []string{"settings", "contacts", "organisations", "groups", "suppressions", "recipients", "waveform", "dataselect", "export"}
	forbiddenVerbs     = map[string]bool{"send": true, "approve": true, "publish": true, "sign": true, "classify": true, "review": true}
)

// Catalogue is tools_gen.json.
type Catalogue struct {
	App      string                    `json:"app"`
	Profiles map[string]map[string]int `json:"profiles"`
	Text     map[string]int            `json:"text"`
	Deny     []string                  `json:"deny"`
	// Egress lists the contracts the tools call, for the assistant's network policy.
	Egress []string       `json:"egress"`
	Tools  []CatalogTool  `json:"tools"`
	Views  []CatalogView  `json:"views"`
	Drafts []CatalogDraft `json:"drafts"`
}

type CatalogTool struct {
	Name        string         `json:"name"`
	Op          string         `json:"op"`
	Contract    string         `json:"contract"`
	Method      string         `json:"method"`
	Path        string         `json:"path"`
	Permission  string         `json:"permission"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"input_schema"`
	PathParams  []string       `json:"path_params,omitempty"`
	Profile     string         `json:"profile"`
	Media       string         `json:"media"`
	Cite        string         `json:"cite"`
	Items       string         `json:"items,omitempty"`
	ItemCite    string         `json:"item_cite,omitempty"`
	Untrusted   []string       `json:"untrusted,omitempty"`
	Drop        []string       `json:"drop,omitempty"`
	Clamp       map[string]int `json:"clamp,omitempty"`
	// Body: the input is sent as the JSON body of an x-read-only POST.
	Body bool `json:"body,omitempty"`
}

type CatalogView struct {
	Name        string         `json:"name"`
	Block       string         `json:"block"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"input_schema"`
	Use         string         `json:"use,omitempty"`
}

type CatalogDraft struct {
	Kind string `json:"kind"`
	// HumanClickOnly: the model only proposes; a person's click saves, and nothing ever submits or sends.
	HumanClickOnly bool          `json:"human_click_only"`
	Open           string        `json:"open"`
	Saved          string        `json:"saved,omitempty"`
	Create         *CatalogRoute `json:"create,omitempty"`
	Update         *CatalogRoute `json:"update,omitempty"`
	Schema         *CatalogRoute `json:"schema,omitempty"`
}

type CatalogRoute struct {
	Op            string         `json:"op"`
	Method        string         `json:"method"`
	Path          string         `json:"path"`
	Permission    string         `json:"permission"`
	RequestSchema map[string]any `json:"request_schema"`
}

// contract is one OpenAPI document, decoded generically for resolving parameters and schemas.
type contract struct {
	name string
	root map[string]any
}

func readContracts(root string) (map[string]*contract, error) {
	files, err := filepath.Glob(filepath.Join(root, "contracts", "openapi", "*.yaml"))
	if err != nil {
		return nil, err
	}
	out := map[string]*contract{}
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			return nil, err
		}
		var v any
		if err := yaml.Unmarshal(b, &v); err != nil {
			return nil, fmt.Errorf("%s: %w", f, err)
		}
		m, _ := normalize(v).(map[string]any)
		name := strings.TrimSuffix(filepath.Base(f), ".yaml")
		out[name] = &contract{name: name, root: m}
	}
	return out, nil
}

// normalize turns YAML's maps into map[string]any, so the result marshals as JSON.
func normalize(v any) any {
	switch x := v.(type) {
	case map[string]any:
		for k, e := range x {
			x[k] = normalize(e)
		}
		return x
	case map[any]any:
		m := map[string]any{}
		for k, e := range x {
			m[fmt.Sprint(k)] = normalize(e)
		}
		return m
	case []any:
		for i, e := range x {
			x[i] = normalize(e)
		}
		return x
	}
	return v
}

// deref follows local $refs.
func (c *contract) deref(v any) (any, error) {
	for range 16 {
		m, ok := v.(map[string]any)
		if !ok {
			return v, nil
		}
		ref, ok := m["$ref"].(string)
		if !ok {
			return v, nil
		}
		if !strings.HasPrefix(ref, "#/") {
			return nil, fmt.Errorf("%s: only local $refs are supported: %s", c.name, ref)
		}
		var cur any = c.root
		for _, seg := range strings.Split(ref[2:], "/") {
			cm, ok := cur.(map[string]any)
			if !ok {
				return nil, fmt.Errorf("%s: $ref %s does not resolve", c.name, ref)
			}
			if cur, ok = cm[seg]; !ok {
				return nil, fmt.Errorf("%s: $ref %s does not resolve", c.name, ref)
			}
		}
		v = cur
	}
	return nil, fmt.Errorf("%s: $ref chain too long", c.name)
}

// inline returns a copy of a schema with every $ref replaced by its target.
func (c *contract) inline(v any, depth int) (any, error) {
	if depth > 24 {
		return nil, fmt.Errorf("%s: schema nests too deep (a recursive $ref?)", c.name)
	}
	v, err := c.deref(v)
	if err != nil {
		return nil, err
	}
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, e := range x {
			if out[k], err = c.inline(e, depth+1); err != nil {
				return nil, err
			}
		}
		return out, nil
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			if out[i], err = c.inline(e, depth+1); err != nil {
				return nil, err
			}
		}
		return out, nil
	}
	return v, nil
}

type resolvedOp struct {
	contract *contract
	method   string
	path     string
	op       map[string]any
	params   []map[string]any
}

func findOp(contracts map[string]*contract, ref string) (*resolvedOp, error) {
	name, id, ok := strings.Cut(ref, ".")
	if !ok {
		return nil, fmt.Errorf("op %q is not <contract>.<operationId>", ref)
	}
	c := contracts[name]
	if c == nil {
		return nil, fmt.Errorf("op %s: no contract %s", ref, name)
	}
	paths, _ := c.root["paths"].(map[string]any)
	var found []*resolvedOp
	for path, item := range paths {
		pi, _ := item.(map[string]any)
		for method, o := range pi {
			om, ok := o.(map[string]any)
			if !ok || !httpMethods[method] || om["operationId"] != id {
				continue
			}
			r := &resolvedOp{contract: c, method: strings.ToUpper(method), path: path, op: om}
			byKey := map[string]int{}
			for _, list := range []any{pi["parameters"], om["parameters"]} {
				ps, _ := list.([]any)
				for _, p := range ps {
					pv, err := c.deref(p)
					if err != nil {
						return nil, err
					}
					pm, _ := pv.(map[string]any)
					key := fmt.Sprint(pm["in"], "/", pm["name"])
					if i, ok := byKey[key]; ok {
						r.params[i] = pm
						continue
					}
					byKey[key] = len(r.params)
					r.params = append(r.params, pm)
				}
			}
			found = append(found, r)
		}
	}
	switch len(found) {
	case 0:
		return nil, fmt.Errorf("op %s: %s has no operationId %s", ref, name, id)
	case 1:
		return found[0], nil
	}
	return nil, fmt.Errorf("op %s: operationId %s is used more than once in %s", ref, id, name)
}

// response is the 200 (or 201) response's media type and schema.
func (r *resolvedOp) response() (string, any, error) {
	resps, _ := r.op["responses"].(map[string]any)
	for _, code := range []string{"200", "201"} {
		rv, ok := resps[code]
		if !ok {
			continue
		}
		rv, err := r.contract.deref(rv)
		if err != nil {
			return "", nil, err
		}
		content, _ := rv.(map[string]any)["content"].(map[string]any)
		for _, media := range sortedAnyKeys(content) {
			mt, _ := content[media].(map[string]any)
			return media, mt["schema"], nil
		}
	}
	return "", nil, nil
}

func (r *resolvedOp) requestSchema() (map[string]any, error) {
	body, err := r.contract.deref(r.op["requestBody"])
	if err != nil {
		return nil, err
	}
	bm, _ := body.(map[string]any)
	content, _ := bm["content"].(map[string]any)
	mt, _ := content["application/json"].(map[string]any)
	if mt == nil {
		return nil, fmt.Errorf("%s %s has no JSON request body", r.method, r.path)
	}
	s, err := r.contract.inline(mt["schema"], 0)
	if err != nil {
		return nil, err
	}
	m, _ := s.(map[string]any)
	return m, nil
}

func sortedAnyKeys(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// pointerIn reports whether a JSON pointer (with * for every element) can address a value of the schema. Open
// schemas (no properties listed) accept any pointer.
func (c *contract) pointerIn(schema any, segs []string, depth int) bool {
	if len(segs) == 0 {
		return true
	}
	if depth > 24 {
		return false
	}
	s, err := c.deref(schema)
	if err != nil {
		return false
	}
	m, ok := s.(map[string]any)
	if !ok {
		return true
	}
	for _, key := range []string{"allOf", "oneOf", "anyOf"} {
		if list, ok := m[key].([]any); ok {
			for _, b := range list {
				if c.pointerIn(b, segs, depth+1) {
					return true
				}
			}
			if _, hasProps := m["properties"]; !hasProps {
				return false
			}
		}
	}
	seg := segs[0]
	if items, ok := m["items"]; ok {
		return seg == "*" && c.pointerIn(items, segs[1:], depth+1)
	}
	props, hasProps := m["properties"].(map[string]any)
	if p, ok := props[seg]; ok {
		return c.pointerIn(p, segs[1:], depth+1)
	}
	if ap, ok := m["additionalProperties"]; ok && ap != false {
		return c.pointerIn(ap, segs[1:], depth+1)
	}
	if t, _ := m["type"].(string); t != "" && t != "object" {
		return false
	}
	return !hasProps
}

func pointerSegs(p string) ([]string, error) {
	if !strings.HasPrefix(p, "/") {
		return nil, fmt.Errorf("pointer %q does not start with /", p)
	}
	return strings.Split(p[1:], "/"), nil
}

// strict turns a schema into the subset strict tool use takes: objects closed with additionalProperties false,
// oneOf as anyOf (without a type beside it), const as a one-value enum, the string formats it knows, and limits and
// patterns moved into the description.
func strict(v any) any {
	m, ok := v.(map[string]any)
	if !ok {
		if l, ok := v.([]any); ok {
			out := make([]any, len(l))
			for i, e := range l {
				out[i] = strict(e)
			}
			return out
		}
		return v
	}
	out := map[string]any{}
	var limits []string
	for _, k := range sortedAnyKeys(m) {
		e := m[k]
		switch k {
		case "type", "description", "enum", "required":
			out[k] = e
		case "const":
			out["enum"] = []any{e}
		case "format":
			if f, _ := e.(string); strictFormats[f] {
				out[k] = e
			}
		case "items":
			out[k] = strict(e)
		case "oneOf", "anyOf":
			out["anyOf"] = strict(e)
		case "properties":
			props := map[string]any{}
			for pk, pv := range e.(map[string]any) {
				props[pk] = strict(pv)
			}
			out[k] = props
		case "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "uniqueItems",
			"minLength", "maxLength", "pattern", "default":
			limits = append(limits, fmt.Sprintf("%s %v", k, e))
		}
	}
	if _, ok := out["properties"]; ok {
		out["type"] = "object"
	}
	if out["type"] == "object" {
		out["additionalProperties"] = false
	}
	if _, ok := out["anyOf"]; ok {
		delete(out, "type")
		delete(out, "additionalProperties")
	}
	if len(limits) > 0 {
		d, _ := out["description"].(string)
		out["description"] = strings.TrimSpace(d + " (" + strings.Join(limits, ", ") + ")")
	}
	return out
}

// strictFormats are the string formats strict tool use takes.
var strictFormats = map[string]bool{"date-time": true, "time": true, "date": true, "duration": true, "email": true,
	"hostname": true, "uri": true, "ipv4": true, "ipv6": true, "uuid": true}

var (
	placeholderRe = regexp.MustCompile(`\{(@?)([A-Za-z_][A-Za-z0-9_]*)\}`)
	toolNameRe    = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)
	profileNameRe = regexp.MustCompile(`^[a-z]+$`)
	snakeRe1      = regexp.MustCompile(`([a-z0-9])([A-Z])`)
	snakeRe2      = regexp.MustCompile(`([A-Z]+)([A-Z][a-z])`)
)

func snake(s string) string {
	return strings.ToLower(snakeRe1.ReplaceAllString(snakeRe2.ReplaceAllString(s, "${1}_${2}"), "${1}_${2}"))
}

// checkRoute checks a console route template: a path, and placeholders only of the kinds allowed.
func checkRoute(tmpl string, ok func(item bool, name string) bool) error {
	if !strings.HasPrefix(tmpl, "/") || strings.Contains(tmpl, "//") {
		return fmt.Errorf("%q is not a console path", tmpl)
	}
	for _, m := range placeholderRe.FindAllStringSubmatch(tmpl, -1) {
		if !ok(m[1] == "@", m[2]) {
			return fmt.Errorf("%q: {%s%s} is not a parameter it may use", tmpl, m[1], m[2])
		}
	}
	if rest := placeholderRe.ReplaceAllString(tmpl, ""); strings.ContainsAny(rest, "{}") {
		return fmt.Errorf("%q: stray brace", tmpl)
	}
	return nil
}

// assistantCatalogue checks tools.yaml against the contracts, the permissions and the assistant app's declaration,
// and returns tools_gen.json and the console's block types. A missing tools.yaml generates nothing.
func assistantCatalogue(root string, ops []Operation, perms map[string]permission, reg Registry) (map[string][]byte, error) {
	if _, err := os.Stat(filepath.Join(root, toolsIn)); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	var spec toolsSpec
	if err := readYAML(filepath.Join(root, toolsIn), &spec); err != nil {
		return nil, err
	}
	contracts, err := readContracts(root)
	if err != nil {
		return nil, err
	}
	cat, err := buildCatalogue(spec, contracts, ops, perms, reg)
	if err != nil {
		return nil, err
	}
	b, err := json.MarshalIndent(cat, "", "  ")
	if err != nil {
		return nil, err
	}
	ts, err := blockTypes(contracts[assistantContract])
	if err != nil {
		return nil, err
	}
	return map[string][]byte{toolsOut: append(b, '\n'), blocksOut: ts}, nil
}

func buildCatalogue(spec toolsSpec, contracts map[string]*contract, ops []Operation, perms map[string]permission, reg Registry) (*Catalogue, error) {
	var errs []error
	fail := func(format string, a ...any) { errs = append(errs, fmt.Errorf("tools.yaml: "+format, a...)) }

	app, ok := reg.Apps[spec.App]
	if !ok || app.Kind != "console" {
		return nil, fmt.Errorf("tools.yaml: app %q is not a console app", spec.App)
	}
	declared := map[string]bool{}
	for _, p := range app.Permissions {
		declared[p] = true
	}
	stepUp := map[string]bool{}
	for _, o := range ops {
		if o.StepUp {
			stepUp[o.Service+"."+o.ID] = true
		}
	}
	used := map[string]bool{}
	usable := func(where, perm string) {
		p, ok := perms[perm]
		switch {
		case perm == "":
			fail("%s has no x-permission", where)
		case !ok:
			fail("%s: permission %s is not in permissions.yaml", where, perm)
		case !p.delegable():
			fail("%s: permission %s is not delegable", where, perm)
		case !declared[perm]:
			fail("%s: permission %s is not declared by the %s app", where, perm, spec.App)
		}
		used[perm] = true
	}

	for name := range spec.Profiles {
		if !profileNameRe.MatchString(name) {
			fail("profile name %q", name)
		}
	}
	cat := &Catalogue{App: spec.App, Profiles: spec.Profiles, Text: spec.Text, Deny: spec.Deny}
	egress := map[string]bool{}
	seenOp := map[string]bool{}
	seenName := map[string]bool{}

	for _, e := range spec.Read {
		where := "read " + e.Op
		if seenOp[e.Op] {
			fail("%s is listed twice", where)
			continue
		}
		seenOp[e.Op] = true
		r, err := findOp(contracts, e.Op)
		if err != nil {
			fail("%v", err)
			continue
		}
		c := r.contract
		body := r.method == "POST" && r.op["x-read-only"] == true
		switch {
		case r.method != "GET" && !body:
			fail("%s is %s; read tools are GET only, or a POST marked x-read-only", where, r.method)
			continue
		case stepUp[e.Op]:
			fail("%s is an x-step-up operation", where)
			continue
		case forbiddenContracts[c.name]:
			fail("%s: the %s contract is never in the catalogue", where, c.name)
			continue
		}
		for _, seg := range strings.Split(r.path, "/") {
			for _, f := range forbiddenSegments {
				if strings.HasPrefix(seg, f) {
					fail("%s: %s routes are never in the catalogue", where, f)
				}
			}
		}
		if strings.HasPrefix(r.path, "/fdsnws/") {
			fail("%s: FDSN web services are never in the catalogue", where)
		}
		perm, _ := r.op["x-permission"].(string)
		usable(where, perm)
		if _, ok := spec.Profiles[e.Profile]; !ok {
			fail("%s: unknown profile %q", where, e.Profile)
		}
		summary, _ := r.op["summary"].(string)
		if e.Description != "" {
			summary = e.Description
		}
		if summary == "" {
			fail("%s has no summary in its contract: give a description", where)
		}

		params := map[string]bool{}
		props := map[string]any{}
		var required, pathParams []string
		for _, p := range r.params {
			name, _ := p["name"].(string)
			in, _ := p["in"].(string)
			if in != "path" && in != "query" {
				continue
			}
			params[name] = true
			s, err := c.inline(p["schema"], 0)
			if err != nil {
				fail("%s: %v", where, err)
				continue
			}
			ps, _ := strict(s).(map[string]any)
			if ps == nil {
				ps = map[string]any{"type": "string"}
			}
			if d, _ := p["description"].(string); d != "" {
				if old, _ := ps["description"].(string); old != "" {
					d += " " + old
				}
				ps["description"] = d
			}
			if max, ok := e.Clamp[name]; ok {
				d, _ := ps["description"].(string)
				ps["description"] = strings.TrimSpace(fmt.Sprintf("%s At most %d.", d, max))
			}
			props[name] = ps
			if in == "path" {
				pathParams = append(pathParams, name)
			}
			if req, _ := p["required"].(bool); req || in == "path" {
				required = append(required, name)
			}
		}
		if body {
			bs, err := r.requestSchema()
			if err != nil {
				fail("%s: %v", where, err)
				continue
			}
			strictBody, _ := strict(bs).(map[string]any)
			bodyProps, _ := strictBody["properties"].(map[string]any)
			for name, ps := range bodyProps {
				if params[name] {
					fail("%s: %s is both a parameter and a body field", where, name)
				}
				params[name] = true
				props[name] = ps
			}
			reqs, _ := strictBody["required"].([]any)
			for _, n := range reqs {
				required = append(required, fmt.Sprint(n))
			}
		}
		for name := range e.Clamp {
			if !params[name] {
				fail("%s: clamp names %s, which the route does not take", where, name)
			}
		}
		media, resp, err := r.response()
		if err != nil {
			fail("%s: %v", where, err)
		}
		isJSON := media == "application/json"
		checkPtr := func(kind, p string) {
			segs, err := pointerSegs(p)
			if err != nil {
				fail("%s: %s: %v", where, kind, err)
				return
			}
			if !isJSON || !c.pointerIn(resp, segs, 0) {
				fail("%s: %s %s is not in the response", where, kind, p)
			}
		}
		if e.Cite == "" {
			fail("%s has no cite", where)
		} else if err := checkRoute(e.Cite, func(item bool, n string) bool { return !item && params[n] }); err != nil {
			fail("%s: cite %v", where, err)
		}
		if e.Items != "" {
			checkPtr("items", e.Items)
		}
		if e.ItemCite != "" {
			if e.Items == "" {
				fail("%s: item_cite needs items", where)
			} else if err := checkRoute(e.ItemCite, func(item bool, n string) bool {
				segs, _ := pointerSegs(e.Items + "/*/" + n)
				return item && isJSON && c.pointerIn(resp, segs, 0)
			}); err != nil {
				fail("%s: item_cite %v", where, err)
			}
		}
		if e.Profile == "list" && e.Items == "" {
			fail("%s: a list needs items", where)
		}
		for _, p := range e.Untrusted {
			checkPtr("untrusted", p)
		}
		for _, p := range e.Drop {
			checkPtr("drop", p)
		}
		name := snake(c.name + "_" + strings.ReplaceAll(e.Op[len(c.name)+1:], "-", "_"))
		if !toolNameRe.MatchString(name) || seenName[name] {
			fail("%s: tool name %q is not valid or not unique", where, name)
		}
		seenName[name] = true
		sort.Strings(required)
		schema := map[string]any{"type": "object", "properties": props, "additionalProperties": false}
		if len(required) > 0 {
			schema["required"] = required
		}
		egress[c.name] = true
		cat.Tools = append(cat.Tools, CatalogTool{
			Name: name, Op: e.Op, Contract: c.name, Method: r.method, Path: r.path, Permission: perm,
			Description: summary, InputSchema: schema, PathParams: pathParams, Profile: e.Profile, Media: media,
			Cite: e.Cite, Items: e.Items, ItemCite: e.ItemCite, Untrusted: e.Untrusted, Drop: e.Drop, Clamp: e.Clamp, Body: body,
		})
	}

	own := contracts[assistantContract]
	if own == nil {
		return nil, fmt.Errorf("tools.yaml: contracts/openapi/%s.yaml is missing", assistantContract)
	}
	blocks := map[string]bool{}
	if b, err := own.deref(map[string]any{"$ref": "#/components/schemas/Block"}); err == nil {
		list, _ := b.(map[string]any)["oneOf"].([]any)
		for _, v := range list {
			ref, _ := v.(map[string]any)["$ref"].(string)
			blocks[strings.TrimPrefix(ref, "#/components/schemas/")] = true
		}
	} else {
		fail("assistant.yaml has no Block schema")
	}
	for _, v := range spec.Views {
		where := "view " + v.Name
		if !toolNameRe.MatchString(v.Name) || seenName[v.Name] || !strings.HasPrefix(v.Name, "show_") {
			fail("%s: a view's name is show_<what>, unique", where)
		}
		seenName[v.Name] = true
		if !blocks[v.Block] {
			fail("%s: %s is not one of assistant.yaml's Block schemas", where, v.Block)
			continue
		}
		if v.Description == "" {
			fail("%s has no description", where)
		}
		s, err := own.inline(map[string]any{"$ref": "#/components/schemas/" + v.Block}, 0)
		if err != nil {
			fail("%s: %v", where, err)
			continue
		}
		if v.Use != "" && !strings.HasPrefix(v.Use, "/") {
			fail("%s: use %q is not a console route", where, v.Use)
		}
		in, _ := strict(withoutReadOnly(s)).(map[string]any)
		props, _ := in["properties"].(map[string]any)
		for _, k := range []string{"kind", "id", "hash", "open"} {
			delete(props, k)
		}
		var req []any
		reqs, _ := in["required"].([]any)
		for _, k := range reqs {
			if _, ok := props[k.(string)]; ok {
				req = append(req, k)
			}
		}
		in["required"] = req
		cat.Views = append(cat.Views, CatalogView{Name: v.Name, Block: v.Block, Description: v.Description, InputSchema: in, Use: v.Use})
	}

	kinds := map[string]bool{}
	if dk, err := own.deref(map[string]any{"$ref": "#/components/schemas/DraftKind"}); err == nil {
		list, _ := dk.(map[string]any)["enum"].([]any)
		for _, k := range list {
			kinds[fmt.Sprint(k)] = true
		}
	} else {
		fail("assistant.yaml has no DraftKind schema")
	}
	seenKind := map[string]bool{}
	route := func(where, op, kind string, set map[string]string, call bool) *CatalogRoute {
		if op == "" {
			return nil
		}
		if set[op] != kind {
			fail("%s: %s is not a route a %s draft may use", where, op, kind)
			return nil
		}
		r, err := findOp(contracts, op)
		if err != nil {
			fail("%v", err)
			return nil
		}
		perm, _ := r.op["x-permission"].(string)
		if call {
			if stepUp[op] {
				fail("%s: %s is an x-step-up operation", where, op)
			}
			if r.method != "POST" && r.method != "PUT" {
				fail("%s: %s is %s; a draft is created or updated", where, op, r.method)
			}
			usable(where+" "+op, perm)
			egress[r.contract.name] = true
		}
		req, err := r.requestSchema()
		if err != nil {
			fail("%s: %s: %v", where, op, err)
		}
		return &CatalogRoute{Op: op, Method: r.method, Path: r.path, Permission: perm, RequestSchema: req}
	}
	for _, d := range spec.Drafts {
		where := "draft " + d.Kind
		if !kinds[d.Kind] || seenKind[d.Kind] {
			fail("%s: not a DraftKind of assistant.yaml, or listed twice", where)
		}
		seenKind[d.Kind] = true
		if d.By != "person" {
			fail("%s: by must be person: only a person's click saves a draft", where)
		}
		if (d.Create == "") == (d.Schema == "") || (d.Update != "" && d.Create == "") {
			fail("%s: give create (and update), or schema for a kind that only opens the app", where)
		}
		if err := checkRoute(d.Open, func(item bool, n string) bool { return !item && n == "draft" }); err != nil {
			fail("%s: open %v", where, err)
		}
		if (d.Saved == "") != (d.Create == "") {
			fail("%s: give saved for a kind with create, and only then", where)
		} else if d.Saved != "" {
			if err := checkRoute(d.Saved, func(item bool, n string) bool { return !item && n == "id" }); err != nil {
				fail("%s: saved %v", where, err)
			}
		}
		cat.Drafts = append(cat.Drafts, CatalogDraft{
			Kind: d.Kind, HumanClickOnly: true, Open: d.Open, Saved: d.Saved,
			Create: route(where, d.Create, d.Kind, draftOps, true),
			Update: route(where, d.Update, d.Kind, draftOps, true),
			Schema: route(where, d.Schema, d.Kind, draftSchemaOnly, false),
		})
	}
	for k := range kinds {
		if !seenKind[k] {
			fail("DraftKind %s has no draft entry", k)
		}
	}

	for _, p := range spec.AlsoDeclared {
		usable("also_declared", p)
	}
	for _, p := range app.Permissions {
		parts := strings.Split(p, ".")
		switch {
		case parts[0] == spec.App:
		case parts[0] == "iam":
			fail("the %s app declares %s: no IAM permission", spec.App, p)
		case forbiddenVerbs[parts[2]] || (parts[0] == "events" && parts[1] == "events" && parts[2] != "get"):
			fail("the %s app declares %s, which only a person may use", spec.App, p)
		case !perms[p].delegable():
			fail("the %s app declares %s, which is not delegable", spec.App, p)
		case !used[p]:
			fail("the %s app declares %s, which no tool, draft or also_declared uses", spec.App, p)
		}
	}

	for c := range egress {
		cat.Egress = append(cat.Egress, c)
	}
	sort.Strings(cat.Egress)
	sort.Slice(errs, func(i, j int) bool { return errs[i].Error() < errs[j].Error() })
	if err := errors.Join(errs...); err != nil {
		return nil, err
	}
	return cat, nil
}

// blockTypes writes the console's TypeScript types for the assistant contract's schemas.
func blockTypes(c *contract) ([]byte, error) {
	comps, _ := c.root["components"].(map[string]any)
	schemas, _ := comps["schemas"].(map[string]any)
	var b bytes.Buffer
	b.WriteString("// Code generated by platform/tools/contractgen from contracts/openapi/assistant.yaml. DO NOT EDIT.\n")
	for _, name := range sortedAnyKeys(schemas) {
		if name == "Error" {
			continue
		}
		s, _ := schemas[name].(map[string]any)
		b.WriteString("\n")
		if d, _ := s["description"].(string); d != "" {
			fmt.Fprintf(&b, "/** %s */\n", strings.TrimSpace(d))
		}
		if _, ok := s["properties"]; ok {
			fmt.Fprintf(&b, "export interface %s %s\n", name, tsObject(s, ""))
		} else {
			fmt.Fprintf(&b, "export type %s = %s;\n", name, tsType(s, ""))
		}
	}
	consts := func(name string, vals []string) {
		q := make([]string, len(vals))
		for i, v := range vals {
			q[i] = fmt.Sprintf("%q", v)
		}
		fmt.Fprintf(&b, "\nexport const %s = [%s] as const;\n", name, strings.Join(q, ", "))
	}
	var kinds []string
	block, _ := schemas["Block"].(map[string]any)
	list, _ := block["oneOf"].([]any)
	for _, v := range list {
		ref, _ := v.(map[string]any)["$ref"].(string)
		bs, err := c.deref(map[string]any{"$ref": ref})
		if err != nil {
			return nil, err
		}
		kind, _ := bs.(map[string]any)["properties"].(map[string]any)["kind"].(map[string]any)
		kinds = append(kinds, fmt.Sprint(kind["const"]))
	}
	consts("BLOCK_KINDS", kinds)
	enumOf := func(v any) []string {
		var out []string
		l, _ := v.(map[string]any)["enum"].([]any)
		for _, e := range l {
			out = append(out, fmt.Sprint(e))
		}
		return out
	}
	chart, _ := schemas["ChartBlock"].(map[string]any)
	consts("CHART_KINDS", enumOf(chart["properties"].(map[string]any)["chart"]))
	consts("DRAFT_KINDS", enumOf(schemas["DraftKind"]))
	return b.Bytes(), nil
}

func tsObject(s map[string]any, indent string) string {
	props, _ := s["properties"].(map[string]any)
	req := map[string]bool{}
	reqs, _ := s["required"].([]any)
	for _, r := range reqs {
		req[fmt.Sprint(r)] = true
	}
	var b strings.Builder
	b.WriteString("{\n")
	for _, k := range sortedAnyKeys(props) {
		p, _ := props[k].(map[string]any)
		if d, _ := p["description"].(string); d != "" {
			fmt.Fprintf(&b, "%s  /** %s */\n", indent, strings.TrimSpace(d))
		}
		opt := "?"
		if req[k] {
			opt = ""
		}
		fmt.Fprintf(&b, "%s  %s%s: %s;\n", indent, k, opt, tsType(p, indent+"  "))
	}
	b.WriteString(indent + "}")
	return b.String()
}

func tsType(v any, indent string) string {
	s, _ := v.(map[string]any)
	if s == nil {
		return "unknown"
	}
	if ref, ok := s["$ref"].(string); ok {
		return strings.TrimPrefix(ref, "#/components/schemas/")
	}
	if c, ok := s["const"]; ok {
		j, _ := json.Marshal(c)
		return string(j)
	}
	if l, ok := s["enum"].([]any); ok {
		parts := make([]string, len(l))
		for i, e := range l {
			j, _ := json.Marshal(e)
			parts[i] = string(j)
		}
		return strings.Join(parts, " | ")
	}
	for _, c := range [][2]string{{"oneOf", " | "}, {"anyOf", " | "}, {"allOf", " & "}} {
		key, sep := c[0], c[1]
		if l, ok := s[key].([]any); ok {
			parts := make([]string, len(l))
			for i, e := range l {
				parts[i] = tsType(e, indent)
				if strings.Contains(parts[i], " ") && !strings.HasPrefix(parts[i], "{") {
					parts[i] = "(" + parts[i] + ")"
				}
			}
			return strings.Join(parts, sep)
		}
	}
	var types []string
	switch t := s["type"].(type) {
	case string:
		types = []string{t}
	case []any:
		for _, e := range t {
			types = append(types, fmt.Sprint(e))
		}
	}
	var parts []string
	for _, t := range types {
		switch t {
		case "string":
			parts = append(parts, "string")
		case "integer", "number":
			parts = append(parts, "number")
		case "boolean":
			parts = append(parts, "boolean")
		case "null":
			parts = append(parts, "null")
		case "array":
			it := tsType(s["items"], indent)
			if strings.Contains(it, " ") && !strings.HasPrefix(it, "{") {
				it = "(" + it + ")"
			}
			parts = append(parts, it+"[]")
		case "object":
			switch {
			case s["properties"] != nil:
				parts = append(parts, tsObject(s, indent))
			case s["additionalProperties"] != nil && s["additionalProperties"] != false && s["additionalProperties"] != true:
				parts = append(parts, "Record<string, "+tsType(s["additionalProperties"], indent)+">")
			default:
				parts = append(parts, "Record<string, unknown>")
			}
		}
	}
	if len(parts) == 0 {
		if s["properties"] != nil {
			return tsObject(s, indent)
		}
		return "unknown"
	}
	return strings.Join(parts, " | ")
}

// withoutReadOnly drops the properties marked readOnly, which the service sets, from a schema and its required.
func withoutReadOnly(v any) any {
	switch x := v.(type) {
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = withoutReadOnly(e)
		}
		return out
	case map[string]any:
		out := map[string]any{}
		gone := map[string]bool{}
		for k, e := range x {
			if k != "properties" {
				out[k] = withoutReadOnly(e)
				continue
			}
			props := map[string]any{}
			for pk, pv := range e.(map[string]any) {
				if pm, ok := pv.(map[string]any); ok && pm["readOnly"] == true {
					gone[pk] = true
					continue
				}
				props[pk] = withoutReadOnly(pv)
			}
			out[k] = props
		}
		if req, ok := out["required"].([]any); ok && len(gone) > 0 {
			var keep []any
			for _, r := range req {
				if !gone[fmt.Sprint(r)] {
					keep = append(keep, r)
				}
			}
			out["required"] = keep
		}
		return out
	}
	return v
}
