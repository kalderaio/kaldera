package authz

import (
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

//go:embed model.json
var modelJSON []byte

type Model struct {
	raw   []byte
	types map[string]*typeDef
	hash  string
}

type typeDef struct {
	Type      string              `json:"type"`
	Relations map[string]*userset `json:"relations"`
	Metadata  *struct {
		Relations map[string]struct {
			Direct []TypeRef `json:"directly_related_user_types"`
		} `json:"relations"`
	} `json:"metadata"`
}

// TypeRef is a user type a relation accepts directly: user, user:* (Wildcard), group#member (Relation), each
// optionally with a condition.
type TypeRef struct {
	Type      string    `json:"type"`
	Relation  string    `json:"relation,omitempty"`
	Wildcard  *struct{} `json:"wildcard,omitempty"`
	Condition string    `json:"condition,omitempty"`
}

type relRef struct {
	Relation string `json:"relation"`
}

type userset struct {
	This            *struct{} `json:"this"`
	ComputedUserset *relRef   `json:"computedUserset"`
	TupleToUserset  *struct {
		Tupleset        relRef `json:"tupleset"`
		ComputedUserset relRef `json:"computedUserset"`
	} `json:"tupleToUserset"`
	Union        *struct{ Child []*userset } `json:"union"`
	Intersection *struct{ Child []*userset } `json:"intersection"`
	Difference   *struct {
		Base     *userset `json:"base"`
		Subtract *userset `json:"subtract"`
	} `json:"difference"`
}

// DefaultModel is the model compiled from contracts/authz/model.fga.
var DefaultModel = mustParseModel(modelJSON)

func mustParseModel(b []byte) *Model {
	m, err := ParseModel(b)
	if err != nil {
		panic(err)
	}
	return m
}

func ParseModel(b []byte) (*Model, error) {
	var doc struct {
		SchemaVersion   string     `json:"schema_version"`
		TypeDefinitions []*typeDef `json:"type_definitions"`
	}
	if err := json.Unmarshal(b, &doc); err != nil {
		return nil, fmt.Errorf("authz: parse model: %w", err)
	}
	if doc.SchemaVersion != "1.1" {
		return nil, fmt.Errorf("authz: model schema %q, want 1.1", doc.SchemaVersion)
	}
	m := &Model{raw: b, types: map[string]*typeDef{}}
	for _, td := range doc.TypeDefinitions {
		m.types[td.Type] = td
	}
	h, err := contentHash(b)
	if err != nil {
		return nil, err
	}
	m.hash = h
	return m, nil
}

func (m *Model) JSON() []byte { return m.raw }

// Hash identifies the model's content, whatever its formatting and the fields a server adds when it stores it.
func (m *Model) Hash() string { return m.hash }

func contentHash(b []byte) (string, error) {
	var v map[string]any
	if err := json.Unmarshal(b, &v); err != nil {
		return "", err
	}
	doc := map[string]any{"schema_version": v["schema_version"], "type_definitions": v["type_definitions"], "conditions": v["conditions"]}
	canon, err := json.Marshal(prune(doc))
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(canon)
	return hex.EncodeToString(sum[:]), nil
}

// prune drops nulls, empty strings, empty objects and empty lists, which a stored model gains or loses.
func prune(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		for k, e := range x {
			if p := prune(e); p != nil {
				out[k] = p
			}
		}
		if len(out) == 0 {
			return nil
		}
		return out
	case []any:
		var out []any
		for _, e := range x {
			if p := prune(e); p != nil {
				out = append(out, p)
			}
		}
		if len(out) == 0 {
			return nil
		}
		return out
	case string:
		if x == "" {
			return nil
		}
	}
	return v
}

func (m *Model) Types() []string {
	out := make([]string, 0, len(m.types))
	for t := range m.types {
		out = append(out, t)
	}
	sort.Strings(out)
	return out
}

func (m *Model) HasRelation(typ, rel string) bool {
	td := m.types[typ]
	return td != nil && td.Relations[rel] != nil
}

func (m *Model) Relations(typ string) []string {
	td := m.types[typ]
	if td == nil {
		return nil
	}
	out := make([]string, 0, len(td.Relations))
	for r := range td.Relations {
		out = append(out, r)
	}
	sort.Strings(out)
	return out
}

func (m *Model) Direct(typ, rel string) []TypeRef {
	td := m.types[typ]
	if td == nil || td.Metadata == nil {
		return nil
	}
	return td.Metadata.Relations[rel].Direct
}

// structural relations are written by the services that own the resources, never granted through IAM.
var structural = map[string]bool{
	"parent": true, "author": true, "shared_editing": true,
	"measure_enabled": true, "locate_enabled": true, "classify_enabled": true,
}

func Structural(rel string) bool { return structural[rel] }

// Grantable lists the relations of typ that can be granted to a principal: roles and the narrow relations.
func (m *Model) Grantable(typ string) []string {
	var out []string
	for _, r := range m.Relations(typ) {
		if !structural[r] && len(m.Direct(typ, r)) > 0 {
			out = append(out, r)
		}
	}
	return out
}

// Accepts reports whether typ#rel takes user (user:a, user:*, group:g#member) in a tuple, with or without condition.
func (m *Model) Accepts(typ, rel, user, condition string) bool {
	utype, uid, urel := splitUser(user)
	for _, d := range m.Direct(typ, rel) {
		if d.Type != utype || d.Condition != condition {
			continue
		}
		switch {
		case d.Wildcard != nil:
			if uid == "*" && urel == "" {
				return true
			}
		case d.Relation != "":
			if urel == d.Relation && uid != "*" {
				return true
			}
		default:
			if urel == "" && uid != "*" {
				return true
			}
		}
	}
	return false
}

// Source is a relation on an object of Type that, granted directly, gives a relation on another type.
type Source struct {
	Type     string
	Relation string
}

// Sources lists every direct grant that can give typ#rel: on the object itself or, through its parents, on the
// objects that contain it. Intersections and exclusions are included whole, so a source may need more than itself.
func (m *Model) Sources(typ, rel string) []Source {
	seen := map[Source]bool{}
	var walk func(typ, rel string)
	walk = func(typ, rel string) {
		k := Source{typ, rel}
		if seen[k] {
			return
		}
		seen[k] = true
		td := m.types[typ]
		if td == nil || td.Relations[rel] == nil {
			return
		}
		var visit func(u *userset)
		visit = func(u *userset) {
			switch {
			case u == nil:
			case u.ComputedUserset != nil:
				walk(typ, u.ComputedUserset.Relation)
			case u.TupleToUserset != nil:
				for _, d := range m.Direct(typ, u.TupleToUserset.Tupleset.Relation) {
					walk(d.Type, u.TupleToUserset.ComputedUserset.Relation)
				}
			case u.Union != nil:
				for _, c := range u.Union.Child {
					visit(c)
				}
			case u.Intersection != nil:
				for _, c := range u.Intersection.Child {
					visit(c)
				}
			case u.Difference != nil:
				visit(u.Difference.Base)
			}
		}
		visit(td.Relations[rel])
	}
	walk(typ, rel)
	var out []Source
	for s := range seen {
		if len(m.Direct(s.Type, s.Relation)) > 0 && !structural[s.Relation] {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Type != out[j].Type {
			return out[i].Type < out[j].Type
		}
		return out[i].Relation < out[j].Relation
	})
	return out
}

func splitUser(u string) (typ, id, rel string) {
	typ, rest, _ := strings.Cut(u, ":")
	id, rel, _ = strings.Cut(rest, "#")
	return typ, id, rel
}

func SplitObject(o string) (typ, id string) {
	typ, id, _ = strings.Cut(o, ":")
	return typ, id
}
