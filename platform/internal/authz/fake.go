package authz

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"
)

// Fake is an in-memory Backend that evaluates the same model as OpenFGA, for tests. It supports every rewrite the
// model uses and the valid_until condition.
type Fake struct {
	Model *Model
	Now   func() time.Time
	// Down makes every call fail as if OpenFGA could not be reached.
	Down bool

	mu     sync.RWMutex
	tuples map[tupleKey]*time.Time
}

type tupleKey struct{ user, relation, object string }

// maxDepth is OpenFGA's default resolution depth.
const maxDepth = 25

// maxWrites is OpenFGA's default limit of tuples in one write request.
const maxWrites = 100

// NewFake returns a Fake on the default model holding tuples. It panics if a tuple is not allowed by the model.
func NewFake(tuples ...Tuple) *Fake {
	f := &Fake{Model: DefaultModel, Now: time.Now, tuples: map[tupleKey]*time.Time{}}
	for len(tuples) > 0 {
		n := min(len(tuples), maxWrites)
		if err := f.Write(context.Background(), tuples[:n], nil); err != nil {
			panic(err)
		}
		tuples = tuples[n:]
	}
	return f
}

func (f *Fake) up() error {
	if f.Down {
		return ErrUnavailable
	}
	return nil
}

func (f *Fake) Ready(context.Context) error { return f.up() }

func (f *Fake) Check(_ context.Context, q Query) (bool, error) {
	if err := f.up(); err != nil {
		return false, err
	}
	f.mu.RLock()
	defer f.mu.RUnlock()
	return f.check(q.User, q.Relation, q.Object, f.Now(), 0)
}

func (f *Fake) BatchCheck(ctx context.Context, qs []Query) ([]bool, error) {
	out := make([]bool, len(qs))
	for i, q := range qs {
		ok, err := f.Check(ctx, q)
		if err != nil {
			return nil, err
		}
		out[i] = ok
	}
	return out, nil
}

func (f *Fake) ListObjects(_ context.Context, user, relation, typ string) ([]string, error) {
	if err := f.up(); err != nil {
		return nil, err
	}
	if !f.Model.HasRelation(typ, relation) {
		return nil, fmt.Errorf("%w: %s#%s", ErrInvalid, typ, relation)
	}
	f.mu.RLock()
	defer f.mu.RUnlock()
	now := f.Now()
	candidates := map[string]bool{}
	for k := range f.tuples {
		for _, o := range []string{k.object, k.user} {
			if t, id := SplitObject(o); t == typ && id != "*" && !strings.Contains(id, "#") {
				candidates[o] = true
			}
		}
	}
	out := []string{}
	for o := range candidates {
		ok, err := f.check(user, relation, o, now, 0)
		if err != nil {
			return nil, err
		}
		if ok {
			out = append(out, o)
		}
	}
	sort.Strings(out)
	return out, nil
}

func (f *Fake) Read(_ context.Context, flt Filter) ([]Tuple, error) {
	if err := f.up(); err != nil {
		return nil, err
	}
	typeOnly := strings.HasSuffix(flt.Object, ":")
	if typeOnly && flt.User == "" || flt.Object == "" && flt.User != "" {
		return nil, fmt.Errorf("%w: reading by user needs an object type", ErrInvalid)
	}
	f.mu.RLock()
	defer f.mu.RUnlock()
	out := []Tuple{}
	for k, exp := range f.tuples {
		if flt.User != "" && k.user != flt.User || flt.Relation != "" && k.relation != flt.Relation {
			continue
		}
		if typeOnly && !strings.HasPrefix(k.object, flt.Object) || !typeOnly && flt.Object != "" && k.object != flt.Object {
			continue
		}
		out = append(out, Tuple{User: k.user, Relation: k.relation, Object: k.object, ValidUntil: exp})
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.Object != b.Object {
			return a.Object < b.Object
		}
		if a.Relation != b.Relation {
			return a.Relation < b.Relation
		}
		return a.User < b.User
	})
	return out, nil
}

func (f *Fake) Write(_ context.Context, writes, deletes []Tuple) error {
	if err := f.up(); err != nil {
		return err
	}
	if len(writes)+len(deletes) > maxWrites {
		return fmt.Errorf("%w: at most %d tuples in one write", ErrInvalid, maxWrites)
	}
	seen := map[tupleKey]bool{}
	for _, t := range append(append([]Tuple{}, writes...), deletes...) {
		k := tupleKey{t.User, t.Relation, t.Object}
		if seen[k] {
			return fmt.Errorf("%w: %s#%s@%s twice in one write", ErrInvalid, t.Object, t.Relation, t.User)
		}
		seen[k] = true
	}
	for _, t := range writes {
		if err := f.Model.validate(t); err != nil {
			return err
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.tuples == nil {
		f.tuples = map[tupleKey]*time.Time{}
	}
	for _, t := range deletes {
		delete(f.tuples, tupleKey{t.User, t.Relation, t.Object})
	}
	for _, t := range writes {
		var exp *time.Time
		if t.ValidUntil != nil {
			v := t.ValidUntil.UTC()
			exp = &v
		}
		f.tuples[tupleKey{t.User, t.Relation, t.Object}] = exp
	}
	return nil
}

// validate refuses a tuple OpenFGA would refuse.
func (m *Model) validate(t Tuple) error {
	typ, id := SplitObject(t.Object)
	if id == "" || strings.ContainsAny(id, "#*: ") || t.User == "" {
		return fmt.Errorf("%w: bad tuple %s#%s@%s", ErrInvalid, t.Object, t.Relation, t.User)
	}
	cond := ""
	if t.ValidUntil != nil {
		cond = "valid_until"
	}
	if !m.HasRelation(typ, t.Relation) || !m.Accepts(typ, t.Relation, t.User, cond) {
		return fmt.Errorf("%w: %s#%s does not take %s%s", ErrInvalid, typ, t.Relation, t.User, map[bool]string{true: " with an expiry"}[cond != ""])
	}
	return nil
}

func (f *Fake) check(user, rel, object string, now time.Time, depth int) (bool, error) {
	if depth > maxDepth {
		return false, errors.New("authz: resolution too deep")
	}
	typ, _ := SplitObject(object)
	td := f.Model.types[typ]
	if td == nil || td.Relations[rel] == nil {
		return false, fmt.Errorf("%w: %s#%s", ErrInvalid, typ, rel)
	}
	return f.eval(td.Relations[rel], user, rel, object, now, depth)
}

func (f *Fake) eval(u *userset, user, rel, object string, now time.Time, depth int) (bool, error) {
	switch {
	case u.This != nil:
		qt, _, qrel := splitUser(user)
		for k, exp := range f.tuples {
			if k.object != object || k.relation != rel || exp != nil && !now.Before(*exp) {
				continue
			}
			if k.user == user {
				return true, nil
			}
			ut, uid, urel := splitUser(k.user)
			if uid == "*" {
				if ut == qt && qrel == "" {
					return true, nil
				}
				continue
			}
			if urel != "" {
				ok, err := f.check(user, urel, ut+":"+uid, now, depth+1)
				if ok || err != nil {
					return ok, err
				}
			}
		}
		return false, nil
	case u.ComputedUserset != nil:
		return f.check(user, u.ComputedUserset.Relation, object, now, depth+1)
	case u.TupleToUserset != nil:
		ts, cu := u.TupleToUserset.Tupleset.Relation, u.TupleToUserset.ComputedUserset.Relation
		for k, exp := range f.tuples {
			if k.object != object || k.relation != ts || exp != nil && !now.Before(*exp) {
				continue
			}
			if pt, _ := SplitObject(k.user); !f.Model.HasRelation(pt, cu) {
				continue
			}
			ok, err := f.check(user, cu, k.user, now, depth+1)
			if ok || err != nil {
				return ok, err
			}
		}
		return false, nil
	case u.Union != nil:
		for _, c := range u.Union.Child {
			ok, err := f.eval(c, user, rel, object, now, depth)
			if ok || err != nil {
				return ok, err
			}
		}
		return false, nil
	case u.Intersection != nil:
		for _, c := range u.Intersection.Child {
			ok, err := f.eval(c, user, rel, object, now, depth)
			if !ok || err != nil {
				return false, err
			}
		}
		return true, nil
	case u.Difference != nil:
		ok, err := f.eval(u.Difference.Base, user, rel, object, now, depth)
		if !ok || err != nil {
			return false, err
		}
		sub, err := f.eval(u.Difference.Subtract, user, rel, object, now, depth)
		return !sub, err
	}
	return false, fmt.Errorf("authz: unsupported rewrite in %s#%s", object, rel)
}
