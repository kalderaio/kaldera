// Package resname builds and parses resources' full names, //<service>.openkaldera.org/<collection>/<id>…, and maps
// them to their objects in the authorization model. The types are generated from contracts/resources.yaml.
package resname

//go:generate go run ../../../platform/tools/contractgen -root ../../..

import (
	"errors"
	"fmt"
	"strings"
)

const Domain = "openkaldera.org"

type Type struct {
	Name    string
	Service string
	Pattern string
	Parents []string
	// Authz is the type in the authorization model, empty when permissions are checked on a parent instead.
	Authz string
	// AuthzID is the object id template; empty means the last variable.
	AuthzID string
}

type Name struct {
	Type Type
	// IDs holds the pattern's variables in order.
	IDs []string
}

var (
	ErrUnknownType = errors.New("resname: unknown resource type")
	ErrMalformed   = errors.New("resname: malformed name")
	ErrNoObject    = errors.New("resname: the resource type has no object in the authorization model")
)

var byName = func() map[string]Type {
	m := make(map[string]Type, len(Types))
	for _, t := range Types {
		m[t.Name] = t
	}
	return m
}()

func Lookup(name string) (Type, bool) {
	t, ok := byName[name]
	return t, ok
}

// Platform is the full name of the platform, the root that contains everything.
var Platform = MustBuild("platform")

// Build returns the full name of a resource of type typ with the pattern's ids in order.
func Build(typ string, ids ...string) (string, error) {
	t, ok := byName[typ]
	if !ok {
		return "", fmt.Errorf("%w %q", ErrUnknownType, typ)
	}
	segs := strings.Split(t.Pattern, "/")
	want := countVars(segs)
	if len(ids) != want {
		return "", fmt.Errorf("%w: %s needs %d ids", ErrMalformed, typ, want)
	}
	next := 0
	for i, s := range segs {
		if !isVar(s) {
			continue
		}
		if err := checkID(ids[next]); err != nil {
			return "", err
		}
		segs[i] = ids[next]
		next++
	}
	return "//" + t.Service + "." + Domain + "/" + strings.Join(segs, "/"), nil
}

func MustBuild(typ string, ids ...string) string {
	n, err := Build(typ, ids...)
	if err != nil {
		panic(err)
	}
	return n
}

func Parse(name string) (Name, error) {
	rest, ok := strings.CutPrefix(name, "//")
	if !ok {
		return Name{}, fmt.Errorf("%w: %q does not start with //", ErrMalformed, name)
	}
	host, path, ok := strings.Cut(rest, "/")
	service, found := strings.CutSuffix(host, "."+Domain)
	if !ok || !found || path == "" {
		return Name{}, fmt.Errorf("%w: %q", ErrMalformed, name)
	}
	segs := strings.Split(path, "/")
	for _, t := range Types {
		if t.Service != service {
			continue
		}
		pat := strings.Split(t.Pattern, "/")
		if len(pat) != len(segs) {
			continue
		}
		var ids []string
		match := true
		for i, p := range pat {
			if isVar(p) {
				if checkID(segs[i]) != nil {
					match = false
					break
				}
				ids = append(ids, segs[i])
			} else if p != segs[i] {
				match = false
				break
			}
		}
		if match {
			return Name{Type: t, IDs: ids}, nil
		}
	}
	return Name{}, fmt.Errorf("%w %q", ErrUnknownType, name)
}

func (n Name) String() string { return MustBuild(n.Type.Name, n.IDs...) }

// ID returns the value of the pattern's variable key, such as "station".
func (n Name) ID(key string) string {
	i := 0
	for _, s := range strings.Split(n.Type.Pattern, "/") {
		if isVar(s) {
			if s[1:len(s)-1] == key {
				return n.IDs[i]
			}
			i++
		}
	}
	return ""
}

// Object returns the resource's object in the authorization model, such as station:ST01.
func (n Name) Object() (string, error) {
	if n.Type.Authz == "" {
		return "", fmt.Errorf("%w: %s", ErrNoObject, n.Type.Name)
	}
	if n.Type.AuthzID == "" {
		return n.Type.Authz + ":" + n.IDs[len(n.IDs)-1], nil
	}
	id := n.Type.AuthzID
	for _, s := range strings.Split(n.Type.Pattern, "/") {
		if isVar(s) {
			id = strings.ReplaceAll(id, s, n.ID(s[1:len(s)-1]))
		}
	}
	return n.Type.Authz + ":" + id, nil
}

func Object(name string) (string, error) {
	n, err := Parse(name)
	if err != nil {
		return "", err
	}
	return n.Object()
}

func isVar(s string) bool { return len(s) > 2 && s[0] == '{' && s[len(s)-1] == '}' }

func countVars(segs []string) int {
	n := 0
	for _, s := range segs {
		if isVar(s) {
			n++
		}
	}
	return n
}

// checkID refuses what cannot appear in a name or an authorization object id.
func checkID(id string) error {
	if id == "" || len(id) > 200 || strings.ContainsAny(id, "/:#*? \t\r\n") {
		return fmt.Errorf("%w: id %q", ErrMalformed, id)
	}
	return nil
}
