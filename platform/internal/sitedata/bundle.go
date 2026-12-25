// Package sitedata keeps an observatory's master data as a reviewed bundle of YAML files, one per area, and moves it
// between a running site and the bundle through each owning service's API: export, a dry-run diff, and an apply per
// area under the importing person's own permissions. Secrets are never in a bundle. Fields that hold precise station
// coordinates are marked, and exporting them needs the precise-location permission.
package sitedata

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
	"gopkg.in/yaml.v3"
)

// Format names this layout in every bundle's manifest.
const Format = "kaldera.sitedata/v1"

const manifestFile = "bundle.yaml"

// Location states of an area with restricted fields.
const (
	LocationsIncluded = "included"
	LocationsWithheld = "withheld"
)

// Manifest is bundle.yaml: what the bundle holds.
type Manifest struct {
	Format     string   `yaml:"format"`
	Site       string   `yaml:"site,omitempty"`
	ExportedAt string   `yaml:"exported_at,omitempty"`
	Areas      []string `yaml:"areas"`
}

// File is one area's file. Header fields are separate; Body holds the area's sections (or a document kind's
// scopes), in the JSON model.
type File struct {
	Area       string
	Kind       string
	Locations  string
	Restricted []string
	Body       map[string]any
}

// Bundle is a directory of area files.
type Bundle struct {
	Dir      string
	Manifest Manifest
	Files    map[string]*File
}

// Item is what an import does to one record or document.
type Item struct {
	Section string                   `json:"section"`
	Key     string                   `json:"key"`
	Action  string                   `json:"action"`
	Changes []settingsdoc.PathChange `json:"changes,omitempty"`
	Note    string                   `json:"note,omitempty"`
	Done    bool                     `json:"done,omitempty"`
	Error   string                   `json:"error,omitempty"`
}

// Actions of an Item.
const (
	Add       = "add"
	Change    = "change"
	Unchanged = "unchanged"
	SiteOnly  = "site-only"
	Blocked   = "blocked"
)

// Plan is an import's effect on one area.
type Plan struct {
	Area    string  `json:"area"`
	Items   []*Item `json:"items"`
	Applied bool    `json:"applied"`
}

// Pending reports whether applying the plan would write anything.
func (p *Plan) Pending() bool {
	for _, it := range p.Items {
		if (it.Action == Add || it.Action == Change) && !it.Done {
			return true
		}
	}
	return false
}

// Area is one file of the bundle and the services that own its data.
type Area interface {
	Name() string
	// Title says in a few words what the area holds.
	Title() string
	// Restricted lists the fields that hold precise coordinates.
	Restricted() []string
	Export(ctx context.Context, s *Site, withhold bool) (*File, error)
	Plan(ctx context.Context, s *Site, f *File) (*Plan, error)
	// Apply writes the plan's additions and changes; failures are recorded on the items. It returns early only for
	// errors that would stop every later write too, such as a missing step-up.
	Apply(ctx context.Context, s *Site, f *File, p *Plan) error
	// Validate checks the file offline, with the rest of the bundle for references.
	Validate(f *File, b *Bundle) []string
	// Sections lists the file's sections in order, each with the field order of its records.
	Sections() []Section
}

// Section is a top-level key of an area file.
type Section struct {
	Name   string
	Fields []string
}

// ReadBundle reads and parses a bundle directory.
func ReadBundle(dir string) (*Bundle, error) {
	raw, err := os.ReadFile(filepath.Join(dir, manifestFile))
	if err != nil {
		return nil, err
	}
	b := &Bundle{Dir: dir, Files: map[string]*File{}}
	dec := yaml.NewDecoder(bytes.NewReader(raw))
	dec.KnownFields(true)
	if err := dec.Decode(&b.Manifest); err != nil {
		return nil, fmt.Errorf("%s: %w", manifestFile, err)
	}
	if b.Manifest.Format != Format {
		return nil, fmt.Errorf("%s: format is %q, not %q", manifestFile, b.Manifest.Format, Format)
	}
	for _, name := range b.Manifest.Areas {
		if AreaByName(name) == nil {
			return nil, fmt.Errorf("%s: unknown area %q", manifestFile, name)
		}
		f, err := readFile(filepath.Join(dir, name+".yaml"))
		if err != nil {
			return nil, err
		}
		if f.Area != name {
			return nil, fmt.Errorf("%s.yaml: says area %q", name, f.Area)
		}
		b.Files[name] = f
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, e := range entries {
		n, ok := strings.CutSuffix(e.Name(), ".yaml")
		if ok && e.Name() != manifestFile && b.Files[n] == nil {
			return nil, fmt.Errorf("%s is not listed in %s", e.Name(), manifestFile)
		}
	}
	return b, nil
}

func readFile(path string) (*File, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var n yaml.Node
	if err := yaml.Unmarshal(raw, &n); err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	v, err := nodeValue(&n)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil, fmt.Errorf("%s: not a mapping", filepath.Base(path))
	}
	f := &File{Body: m}
	f.Area, _ = m["area"].(string)
	f.Kind, _ = m["kind"].(string)
	f.Locations, _ = m["locations"].(string)
	if rs, ok := m["restricted"].([]any); ok {
		for _, r := range rs {
			s, _ := r.(string)
			f.Restricted = append(f.Restricted, s)
		}
	}
	for _, k := range []string{"area", "kind", "locations", "restricted"} {
		delete(m, k)
	}
	return f, nil
}

// nodeValue converts YAML to the JSON model. Timestamps stay strings, as the services send them.
func nodeValue(n *yaml.Node) (any, error) {
	switch n.Kind {
	case yaml.DocumentNode:
		if len(n.Content) == 0 {
			return nil, nil
		}
		return nodeValue(n.Content[0])
	case yaml.AliasNode:
		return nil, fmt.Errorf("line %d: anchors and aliases are not used in a bundle", n.Line)
	case yaml.MappingNode:
		m := make(map[string]any, len(n.Content)/2)
		for i := 0; i+1 < len(n.Content); i += 2 {
			k := n.Content[i].Value
			if _, dup := m[k]; dup {
				return nil, fmt.Errorf("line %d: %q appears twice", n.Content[i].Line, k)
			}
			v, err := nodeValue(n.Content[i+1])
			if err != nil {
				return nil, err
			}
			m[k] = v
		}
		return m, nil
	case yaml.SequenceNode:
		l := make([]any, 0, len(n.Content))
		for _, c := range n.Content {
			v, err := nodeValue(c)
			if err != nil {
				return nil, err
			}
			l = append(l, v)
		}
		return l, nil
	}
	switch n.ShortTag() {
	case "!!null":
		return nil, nil
	case "!!bool":
		var b bool
		err := n.Decode(&b)
		return b, err
	case "!!int", "!!float":
		var f float64
		if err := n.Decode(&f); err != nil {
			return nil, fmt.Errorf("line %d: %w", n.Line, err)
		}
		return f, nil
	}
	return n.Value, nil
}

// WriteBundle writes the manifest and the area files, replacing those files.
func WriteBundle(dir string, m Manifest, files []*File) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	m.Format = Format
	m.Areas = nil
	for _, f := range files {
		m.Areas = append(m.Areas, f.Area)
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(m); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, manifestFile), buf.Bytes(), 0o644); err != nil {
		return err
	}
	for _, f := range files {
		raw, err := EncodeFile(f)
		if err != nil {
			return fmt.Errorf("%s: %w", f.Area, err)
		}
		if err := os.WriteFile(filepath.Join(dir, f.Area+".yaml"), raw, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// EncodeFile renders an area file: the header, then the sections in the area's order with record fields in order.
func EncodeFile(f *File) ([]byte, error) {
	a := AreaByName(f.Area)
	if a == nil {
		return nil, fmt.Errorf("unknown area %q", f.Area)
	}
	root := &yaml.Node{Kind: yaml.MappingNode}
	add := func(k string, v *yaml.Node) {
		root.Content = append(root.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: k}, v)
	}
	add("area", str(f.Area))
	if f.Kind != "" {
		add("kind", str(f.Kind))
	}
	if len(a.Restricted()) > 0 {
		loc := str(f.Locations)
		loc.LineComment = "precise station coordinates; reading them needs the precise-location permission"
		add("locations", loc)
		rs := &yaml.Node{Kind: yaml.SequenceNode}
		for _, r := range a.Restricted() {
			rs.Content = append(rs.Content, str(r))
		}
		add("restricted", rs)
	}
	for _, s := range a.Sections() {
		v, ok := f.Body[s.Name]
		if !ok {
			continue
		}
		n, err := ordered(v, s.Fields)
		if err != nil {
			return nil, err
		}
		add(s.Name, n)
	}
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(&yaml.Node{Kind: yaml.DocumentNode, Content: []*yaml.Node{root}}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func str(s string) *yaml.Node {
	n := &yaml.Node{}
	_ = n.Encode(s)
	return n
}

// ordered encodes v; maps (a record, or each record of a list) put fields first in that order, then the rest sorted.
func ordered(v any, fields []string) (*yaml.Node, error) {
	switch x := v.(type) {
	case []any:
		n := &yaml.Node{Kind: yaml.SequenceNode}
		for _, e := range x {
			c, err := ordered(e, fields)
			if err != nil {
				return nil, err
			}
			n.Content = append(n.Content, c)
		}
		return n, nil
	case map[string]any:
		if len(fields) == 0 {
			break
		}
		n := &yaml.Node{Kind: yaml.MappingNode}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.SliceStable(keys, func(i, j int) bool { return rank(fields, keys[i]) < rank(fields, keys[j]) })
		for _, k := range keys {
			c := &yaml.Node{}
			if err := c.Encode(x[k]); err != nil {
				return nil, err
			}
			n.Content = append(n.Content, str(k), c)
		}
		return n, nil
	}
	n := &yaml.Node{}
	return n, n.Encode(v)
}

func rank(fields []string, k string) string {
	if i := slices.Index(fields, k); i >= 0 {
		return fmt.Sprintf("0%03d", i)
	}
	return "1" + k
}

// records returns a list section's records.
func (f *File) records(section string) ([]map[string]any, error) {
	v, ok := f.Body[section]
	if !ok || v == nil {
		return nil, nil
	}
	l, ok := v.([]any)
	if !ok {
		return nil, fmt.Errorf("%s: %s is not a list", f.Area, section)
	}
	out := make([]map[string]any, 0, len(l))
	for i, e := range l {
		m, ok := e.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("%s: %s[%d] is not a mapping", f.Area, section, i)
		}
		out = append(out, m)
	}
	return out, nil
}

// withheld reports whether the file was exported without precise coordinates.
func (f *File) withheld() bool { return f.Locations == LocationsWithheld }

// checkHeader checks an area file's location marking.
func checkHeader(a Area, f *File) []string {
	var errs []string
	if len(a.Restricted()) == 0 {
		if f.Locations != "" || len(f.Restricted) > 0 {
			errs = append(errs, "locations and restricted are only for areas with station coordinates")
		}
		return errs
	}
	if f.Locations != LocationsIncluded && f.Locations != LocationsWithheld {
		errs = append(errs, "locations must be included or withheld")
	}
	if !slices.Equal(f.Restricted, a.Restricted()) {
		errs = append(errs, "restricted must list "+strings.Join(a.Restricted(), ", "))
	}
	if f.withheld() {
		for _, p := range a.Restricted() {
			if hasPath(f.Body, p) {
				errs = append(errs, p+" is present although locations are withheld")
			}
		}
	}
	return errs
}

func numbered(errs []string, prefix string) []string {
	out := make([]string, len(errs))
	for i, e := range errs {
		out[i] = prefix + e
	}
	return out
}

var errWithheld = errors.New("this file was exported without precise coordinates, so it cannot be imported; export it " +
	"again with the precise-location permission")

func itoa(i int) string { return strconv.Itoa(i) }
