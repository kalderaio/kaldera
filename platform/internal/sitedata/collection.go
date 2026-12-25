package sitedata

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

// Collection describes one kind of record a service keeps, and how a bundle names it. Records are matched between
// the bundle and the site by a natural key, never by the site's generated ids, and references between records are
// written as the referenced record's key.
type Collection struct {
	// Name is unique across areas ("lahar.rivers"); Section is the key in the area file ("rivers").
	Name, Section string
	Service       string
	// List is the GET route and ListKey the field of its answer that holds the records.
	List, ListKey string
	// Lister replaces List for records that need more than one call.
	Lister func(ctx context.Context, s *Site) ([]map[string]any, error)
	// Singleton keeps one record (a service's settings), written as a mapping rather than a list.
	Singleton bool
	// Envelope is the field of a versioned singleton's answer that holds it: GET gives {version, Envelope: {...}}
	// and PUT takes the same, naming the version it replaces.
	Envelope string
	// ID is the site's identifier field (default "id"); Key are the bundle fields that identify a record.
	ID  string
	Key []string
	// Person identifies records that are people by Person.Key instead; Key then lists the fields a record needs.
	Person func(rec map[string]any) Person
	// Fields are the API fields a bundle carries, in the order a file shows them.
	Fields []string
	// Strip removes nested server-managed fields ("variants[].whatsapp_reason").
	Strip []string
	Refs  []Ref
	// Restricted are fields with precise coordinates.
	Restricted []string
	// Info fields are shown for review but neither compared nor written.
	Info []string
	// Fixed fields cannot change once created and are not sent on update; Omit are never sent in a body.
	Fixed, Omit []string
	// Create and Update are "METHOD /path"; {id} is the site id and {key} the record's key. Empty: not possible
	// through the API, and CreateNote says what to do instead.
	Create, Update string
	CreateNote     string
	// UpdateNote warns about a side effect of an update.
	UpdateNote string
	Subs       []Sub
	// Batch creates records together: the route takes {Batch.Wrap: [records]}.
	Batch *Batch
	// Ignore skips site records that are not master data (expired, built in).
	Ignore func(rec map[string]any) bool
	// Clean tidies a record in the bundle's form, such as dropping expired memberships.
	Clean func(rec map[string]any)
	// AddNote says what follows the creation of a record.
	AddNote string
	// Check blocks a record the site cannot take yet, saying why.
	Check func(ctx context.Context, s *Site, rec map[string]any) (string, error)
}

// Ref is a field that holds another record's site id. In the bundle it is renamed As and holds that record's key.
type Ref struct {
	Path string
	As   string
	To   string
}

func (r Ref) bundlePath() string {
	if r.As == "" {
		return r.Path
	}
	i := strings.LastIndex(r.Path, ".")
	return r.Path[:i+1] + r.As
}

func (r Ref) leaf() (apiField, bundleField string) {
	a := r.Path[strings.LastIndex(r.Path, ".")+1:]
	b := r.bundlePath()
	return a, b[strings.LastIndex(b, ".")+1:]
}

// Sub is a field written through its own route after the record: PUT /v1/rivers/{id}/thresholds.
type Sub struct {
	Field string
	Route string
	// Wrap sends {Wrap: value} instead of the value itself.
	Wrap string
	// PerKey writes each entry of a mapping through the route, with {key} the entry's name.
	PerKey bool
	// OnCreate sends the field in the create body instead.
	OnCreate bool
}

// Batch is a create route that takes many records at once.
type Batch struct {
	Route string
	Wrap  string
	Max   int
}

var collections = map[string]*Collection{}

func register(cs ...*Collection) []*Collection {
	for _, c := range cs {
		if c.ID == "" {
			c.ID = "id"
		}
		collections[c.Name] = c
	}
	return cs
}

func (c *Collection) bundleFields() []string {
	out := slices.Clone(c.Fields)
	for _, r := range c.Refs {
		if !strings.Contains(r.Path, ".") && r.As != "" {
			out[slices.Index(out, r.Path)] = r.As
		}
	}
	return out
}

func (c *Collection) keyOf(rec map[string]any) string {
	if c.Singleton {
		return c.Section
	}
	if c.Person != nil {
		return c.Person(rec).Key()
	}
	parts := make([]string, len(c.Key))
	for i, k := range c.Key {
		parts[i] = scalar(rec[k])
	}
	return strings.Join(parts, "/")
}

func scalar(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return fmt.Sprintf("%g", x)
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// Site is a running site seen through its APIs, with the records read so far.
type Site struct {
	C     *Client
	cache map[string]*index
}

func NewSite(c *Client) *Site { return &Site{C: c, cache: map[string]*index{}} }

type siteRec struct {
	ID  string
	Key string
	Rec map[string]any
}

type index struct {
	recs  []*siteRec
	byID  map[string]*siteRec
	byKey map[string][]*siteRec
}

// forget drops a collection's cached records after a write.
func (s *Site) forget(name string) { delete(s.cache, name) }

func (s *Site) index(ctx context.Context, name string) (*index, error) {
	if ix, ok := s.cache[name]; ok {
		return ix, nil
	}
	c := collections[name]
	if c == nil {
		return nil, fmt.Errorf("no collection %s", name)
	}
	raw, err := s.list(ctx, c)
	if err != nil {
		return nil, err
	}
	ix := &index{byID: map[string]*siteRec{}, byKey: map[string][]*siteRec{}}
	s.cache[name] = ix
	if !c.keyIsRef() {
		// Records that refer to others of their own kind find their keys here while the index is built.
		for _, r := range raw {
			ix.byID[scalar(r[c.ID])] = &siteRec{ID: scalar(r[c.ID]), Key: c.keyOf(r)}
		}
	}
	for _, r := range raw {
		if c.Ignore != nil && c.Ignore(r) {
			continue
		}
		rec, err := s.toBundle(ctx, c, r)
		if err != nil {
			delete(s.cache, name)
			return nil, err
		}
		sr := &siteRec{ID: scalar(r[c.ID]), Rec: rec}
		sr.Key = c.keyOf(rec)
		ix.recs = append(ix.recs, sr)
		ix.byID[sr.ID] = sr
		ix.byKey[sr.Key] = append(ix.byKey[sr.Key], sr)
	}
	sort.SliceStable(ix.recs, func(i, j int) bool { return ix.recs[i].Key < ix.recs[j].Key })
	return ix, nil
}

func (s *Site) list(ctx context.Context, c *Collection) ([]map[string]any, error) {
	if c.Lister != nil {
		return c.Lister(ctx, s)
	}
	var out map[string]any
	if err := s.C.Do(ctx, http.MethodGet, c.Service, c.List, nil, &out); err != nil {
		return nil, err
	}
	if c.Envelope != "" {
		out, _ = out[c.Envelope].(map[string]any)
	}
	if c.Singleton {
		return []map[string]any{out}, nil
	}
	l, _ := out[c.ListKey].([]any)
	recs := make([]map[string]any, 0, len(l))
	for _, e := range l {
		if m, ok := e.(map[string]any); ok {
			recs = append(recs, m)
		}
	}
	return recs, nil
}

// toBundle turns a site record into the bundle's form: the carried fields, with references as keys.
func (s *Site) toBundle(ctx context.Context, c *Collection, raw map[string]any) (map[string]any, error) {
	rec := map[string]any{}
	for _, f := range c.Fields {
		if v, ok := raw[f]; ok {
			rec[f] = plain(v)
		}
	}
	for _, p := range c.Strip {
		deletePath(rec, p)
	}
	if c.Clean != nil {
		c.Clean(rec)
	}
	for _, r := range c.Refs {
		var err error
		apiF, bundleF := r.leaf()
		walk(rec, r.Path, func(m map[string]any, _ string) {
			v, ok := m[apiF]
			if !ok || err != nil {
				return
			}
			var out any
			out, err = s.mapIDs(ctx, r.To, v, func(ix *index, id string) (string, error) {
				if sr, ok := ix.byID[id]; ok {
					return sr.Key, nil
				}
				return "", errUnresolved
			})
			delete(m, apiF)
			m[bundleF] = out
		})
		if err != nil {
			return nil, err
		}
	}
	return rec, nil
}

var (
	errUnresolved = errors.New("unresolved reference")
	errAmbiguous  = errors.New("ambiguous reference")
)

// mapIDs maps a reference value (one string or a list) through fn on the referenced collection.
func (s *Site) mapIDs(ctx context.Context, to string, v any, fn func(*index, string) (string, error)) (any, error) {
	if v == nil {
		return nil, nil
	}
	ix, err := s.index(ctx, to)
	if err != nil {
		return nil, err
	}
	one := func(x any) (string, error) {
		id, _ := x.(string)
		if id == "" {
			return "", nil
		}
		out, err := fn(ix, id)
		if errors.Is(err, errUnresolved) {
			return "", fmt.Errorf("%w: %s %q", errUnresolved, to, id)
		}
		return out, err
	}
	if l, ok := v.([]any); ok {
		out := make([]any, 0, len(l))
		for _, x := range l {
			m, err := one(x)
			if err != nil {
				return nil, err
			}
			out = append(out, m)
		}
		return out, nil
	}
	return one(v)
}

func (c *Collection) keyIsRef() bool {
	for _, r := range c.Refs {
		if _, b := r.leaf(); slices.Contains(c.Key, b) && !strings.Contains(r.Path, ".") {
			return true
		}
	}
	return false
}

// fromBundle turns a bundle record into a request body for the site, resolving keys to the site's ids.
func (s *Site) fromBundle(ctx context.Context, c *Collection, rec map[string]any, create, withheld bool) (map[string]any, error) {
	body := plainMap(rec)
	for _, r := range c.Refs {
		var err error
		apiF, bundleF := r.leaf()
		walk(body, r.bundlePath(), func(m map[string]any, _ string) {
			v, ok := m[bundleF]
			if !ok || err != nil {
				return
			}
			var out any
			out, err = s.mapIDs(ctx, r.To, v, func(ix *index, key string) (string, error) {
				to := collections[r.To]
				keys, recs := ix.keysRecs()
				switch m := to.lookup(key, keys, recs); len(m) {
				case 0:
					return "", errUnresolved
				case 1:
					return ix.recs[m[0]].ID, nil
				default:
					return "", fmt.Errorf("%w: %s", errAmbiguous, to.ambiguous(key, pick(recs, m)))
				}
			})
			delete(m, bundleF)
			m[apiF] = out
		})
		if err != nil {
			return nil, err
		}
	}
	drop := slices.Concat(c.Omit, c.Info)
	if !create {
		drop = append(drop, c.Fixed...)
	}
	if withheld {
		drop = append(drop, c.Restricted...)
	}
	for _, f := range drop {
		delete(body, f)
	}
	return body, nil
}

// canonRefs writes each reference that names exactly one site record as that record's key, as an export would.
func (s *Site) canonRefs(ctx context.Context, c *Collection, rec map[string]any) (map[string]any, error) {
	out := plainMap(rec)
	for _, r := range c.Refs {
		ix, err := s.index(ctx, r.To)
		if err != nil {
			return nil, err
		}
		to := collections[r.To]
		keys, recs := ix.keysRecs()
		canon := func(v any) any {
			if k, ok := v.(string); ok {
				if m := to.lookup(k, keys, recs); len(m) == 1 {
					return keys[m[0]]
				}
			}
			return v
		}
		_, bundleF := r.leaf()
		walk(out, r.bundlePath(), func(m map[string]any, _ string) {
			switch v := m[bundleF].(type) {
			case []any:
				for i := range v {
					v[i] = canon(v[i])
				}
			case string:
				m[bundleF] = canon(v)
			}
		})
	}
	return out, nil
}

func (c *Collection) route(route, id, key string) (method, path string) {
	method, path, _ = strings.Cut(route, " ")
	r := strings.NewReplacer("{id}", escape(id), "{key}", escape(key))
	return method, r.Replace(path)
}

// comparable is what a diff looks at: the bundle record's fields only (a field a bundle leaves out keeps the site's
// value), without informational and, when withheld, restricted fields.
func (c *Collection) comparable(rec, against map[string]any, withheld bool) map[string]any {
	out := map[string]any{}
	for k, v := range rec {
		if _, ok := against[k]; !ok && against != nil {
			continue
		}
		out[k] = v
	}
	for _, f := range c.Info {
		delete(out, f)
	}
	if withheld {
		for _, f := range c.Restricted {
			delete(out, f)
		}
	}
	return out
}

func diffRecs(old, new map[string]any) []settingsdoc.PathChange {
	a, _ := json.Marshal(old)
	b, _ := json.Marshal(new)
	return settingsdoc.Diff(a, b)
}

// planCollection compares the bundle's records of one collection with the site's.
func (s *Site) planCollection(ctx context.Context, c *Collection, f *File) ([]*Item, error) {
	recs, err := c.fileRecords(f)
	if err != nil {
		return nil, err
	}
	ix, err := s.index(ctx, c.Name)
	if err != nil {
		return nil, err
	}
	var items []*Item
	seen := map[string]bool{}
	for _, rec := range recs {
		key := c.keyOf(rec)
		seen[key] = true
		it := &Item{Section: c.Section, Key: key}
		items = append(items, it)
		if c.Check != nil {
			why, err := c.Check(ctx, s, rec)
			if err != nil {
				return nil, err
			}
			if why != "" {
				it.Action, it.Note = Blocked, why
				continue
			}
		}
		switch m := ix.byKey[key]; {
		case len(m) > 1:
			it.Action, it.Note = Blocked, c.siteClash(m)
		case len(m) == 0 && c.Create == "" && c.Batch == nil:
			it.Action, it.Note = Blocked, c.CreateNote
		case len(m) == 0:
			it.Action, it.Note = Add, c.AddNote
			if f.withheld() && len(c.Restricted) > 0 {
				it.Action, it.Note = Blocked, "a new record needs its coordinates, which this file withholds"
			}
		default:
			canon, err := s.canonRefs(ctx, c, rec)
			if err != nil {
				return nil, err
			}
			mine := c.comparable(canon, nil, f.withheld())
			it.Changes = diffRecs(c.comparable(m[0].Rec, mine, f.withheld()), mine)
			it.Action = Unchanged
			if len(it.Changes) > 0 {
				it.Action, it.Note = Change, c.UpdateNote
				if c.Update == "" && c.Batch == nil && !c.subsOnly(it.Changes) {
					it.Action, it.Note = Blocked, "this record cannot be edited through the API; change it on the site"
				}
			}
		}
	}
	for _, sr := range ix.recs {
		if !seen[sr.Key] && !c.Singleton {
			items = append(items, &Item{Section: c.Section, Key: sr.Key, Action: SiteOnly, Note: "kept; an import never removes"})
		}
	}
	return items, nil
}

func (c *Collection) subsOnly(changes []settingsdoc.PathChange) bool {
	for _, ch := range changes {
		if !slices.ContainsFunc(c.Subs, func(s Sub) bool { return s.Field == topField(ch.Path) }) {
			return false
		}
	}
	return true
}

func (c *Collection) fileRecords(f *File) ([]map[string]any, error) {
	if c.Singleton {
		v, ok := f.Body[c.Section]
		if !ok || v == nil {
			return nil, nil
		}
		m, ok := v.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("%s: %s is not a mapping", f.Area, c.Section)
		}
		return []map[string]any{m}, nil
	}
	return f.records(c.Section)
}

// applyCollection writes the collection's planned additions and changes. Records that refer to records of the same
// collection not yet created wait for a later pass.
func (s *Site) applyCollection(ctx context.Context, c *Collection, f *File, items []*Item) error {
	recs, err := c.fileRecords(f)
	if err != nil {
		return err
	}
	byKey := map[string]map[string]any{}
	for _, r := range recs {
		byKey[c.keyOf(r)] = r
	}
	var pending []*Item
	for _, it := range items {
		if it.Section == c.Section && (it.Action == Add || it.Action == Change) && !it.Done {
			pending = append(pending, it)
		}
	}
	for len(pending) > 0 {
		var later []*Item
		var batch []map[string]any
		var batched []*Item
		for _, it := range pending {
			body, err := s.fromBundle(ctx, c, byKey[it.Key], it.Action == Add, f.withheld())
			if errors.Is(err, errUnresolved) && s.selfRef(c, err) {
				later = append(later, it)
				continue
			}
			if err != nil {
				it.Error = err.Error()
				continue
			}
			if c.Batch != nil {
				batch, batched = append(batch, body), append(batched, it)
				continue
			}
			if err := s.write(ctx, c, it, byKey[it.Key], body); err != nil {
				if StepUp(err) {
					return err
				}
				it.Error = err.Error()
				continue
			}
			it.Done = true
		}
		if err := s.writeBatch(ctx, c, batch, batched); err != nil {
			return err
		}
		s.forget(c.Name)
		if len(later) == len(pending) {
			for _, it := range later {
				it.Error = "refers to a record of the same kind that could not be created"
			}
			break
		}
		pending = later
	}
	return nil
}

func (s *Site) selfRef(c *Collection, err error) bool {
	return strings.Contains(err.Error(), ": "+c.Name+" ")
}

func (s *Site) writeBatch(ctx context.Context, c *Collection, bodies []map[string]any, items []*Item) error {
	max := c.Batch.maxOr(len(bodies))
	for i := 0; i < len(bodies); i += max {
		j := min(i+max, len(bodies))
		method, path := c.route(c.Batch.Route, "", "")
		err := s.C.Do(ctx, method, c.Service, path, map[string]any{c.Batch.Wrap: anyList(bodies[i:j])}, nil)
		if StepUp(err) {
			return err
		}
		for _, it := range items[i:j] {
			if err != nil {
				it.Error = err.Error()
			} else {
				it.Done = true
			}
		}
	}
	return nil
}

func (b *Batch) maxOr(n int) int {
	if b == nil || b.Max <= 0 {
		return max(n, 1)
	}
	return b.Max
}

func anyList(ms []map[string]any) []any {
	out := make([]any, len(ms))
	for i, m := range ms {
		out[i] = m
	}
	return out
}

func (s *Site) write(ctx context.Context, c *Collection, it *Item, rec, body map[string]any) error {
	key := it.Key
	var id string
	subs := map[string]any{}
	for _, sub := range c.Subs {
		if v, ok := body[sub.Field]; ok {
			subs[sub.Field] = v
		}
		if !(it.Action == Add && sub.OnCreate) {
			delete(body, sub.Field)
		}
	}
	changed := map[string]bool{}
	if it.Action == Add {
		method, path := c.route(c.Create, "", key)
		var out map[string]any
		if err := s.C.Do(ctx, method, c.Service, path, body, &out); err != nil {
			return err
		}
		id = scalar(out[c.ID])
		if id == "" {
			id = scalar(rec[c.ID])
		}
		for _, sub := range c.Subs {
			changed[sub.Field] = !sub.OnCreate
		}
	} else {
		ix, err := s.index(ctx, c.Name)
		if err != nil {
			return err
		}
		id = ix.byKey[key][0].ID
		for _, ch := range it.Changes {
			changed[topField(ch.Path)] = true
		}
		if c.Envelope != "" {
			var cur struct {
				Version int `json:"version"`
			}
			if err := s.C.Do(ctx, http.MethodGet, c.Service, c.List, nil, &cur); err != nil {
				return err
			}
			body = map[string]any{"version": cur.Version, c.Envelope: body}
		}
		if c.Update != "" && !c.subsOnly(it.Changes) {
			method, path := c.route(c.Update, id, key)
			if err := s.C.Do(ctx, method, c.Service, path, body, nil); err != nil {
				return err
			}
		}
	}
	for _, sub := range c.Subs {
		v, ok := subs[sub.Field]
		if !ok || !changed[sub.Field] {
			continue
		}
		if err := s.writeSub(ctx, c, sub, id, key, v); err != nil {
			return fmt.Errorf("%s: %w", sub.Field, err)
		}
	}
	return nil
}

func (s *Site) writeSub(ctx context.Context, c *Collection, sub Sub, id, key string, v any) error {
	if sub.PerKey {
		m, _ := v.(map[string]any)
		names := make([]string, 0, len(m))
		for k := range m {
			names = append(names, k)
		}
		sort.Strings(names)
		for _, k := range names {
			method, path := c.route(sub.Route, id, k)
			if err := s.C.Do(ctx, method, c.Service, path, m[k], nil); err != nil {
				return err
			}
		}
		return nil
	}
	body := v
	if sub.Wrap != "" {
		body = map[string]any{sub.Wrap: v}
	}
	method, path := c.route(sub.Route, id, key)
	return s.C.Do(ctx, method, c.Service, path, body, nil)
}

// exportCollection reads the site's records in the bundle's form, sorted by key.
func (s *Site) exportCollection(ctx context.Context, c *Collection, withhold bool) (any, error) {
	ix, err := s.index(ctx, c.Name)
	if err != nil {
		return nil, err
	}
	out := make([]any, 0, len(ix.recs))
	for _, sr := range ix.recs {
		rec := plainMap(sr.Rec)
		if withhold {
			for _, f := range c.Restricted {
				delete(rec, f)
			}
		}
		out = append(out, rec)
	}
	if c.Singleton {
		if len(out) == 0 {
			return nil, nil
		}
		return out[0], nil
	}
	return out, nil
}

// validateCollection checks a collection's records offline: known fields, keys present and unique, references
// that resolve within the bundle when the referenced area is in it.
func validateCollection(c *Collection, f *File, b *Bundle) []string {
	recs, err := c.fileRecords(f)
	if err != nil {
		return []string{err.Error()}
	}
	var errs []string
	known := c.bundleFields()
	seen := map[string]int{}
	for i, rec := range recs {
		where := fmt.Sprintf("%s[%d]", c.Section, i)
		if c.Singleton {
			where = c.Section
		}
		for k := range rec {
			if !slices.Contains(known, k) {
				errs = append(errs, fmt.Sprintf("%s: unknown field %q", where, k))
			}
		}
		for _, k := range c.Key {
			if scalar(rec[k]) == "" {
				errs = append(errs, fmt.Sprintf("%s: %s is required", where, k))
			}
		}
		key := c.keyOf(rec)
		if j, dup := seen[key]; dup {
			errs = append(errs, fmt.Sprintf("%s: %s", where, c.bundleClash(recs, j, i)))
		} else {
			seen[key] = i
		}
		for _, r := range c.Refs {
			errs = append(errs, checkRef(r, rec, where, b)...)
		}
	}
	return errs
}

func checkRef(r Ref, rec map[string]any, where string, b *Bundle) []string {
	to := collections[r.To]
	var keys []string
	var recs []map[string]any
	found := false
	for name, f := range b.Files {
		a := AreaByName(name)
		ca, ok := a.(*collectionArea)
		if !ok || !slices.Contains(ca.colls, to) {
			continue
		}
		recs, _ = to.fileRecords(f)
		keys = make([]string, len(recs))
		for i, x := range recs {
			keys[i] = to.keyOf(x)
		}
		found = true
	}
	if !found {
		return nil
	}
	var errs []string
	_, bundleF := r.leaf()
	walk(rec, r.bundlePath(), func(m map[string]any, _ string) {
		var vals []any
		switch v := m[bundleF].(type) {
		case string:
			vals = []any{v}
		case []any:
			vals = v
		}
		for _, v := range vals {
			k, _ := v.(string)
			if k == "" {
				continue
			}
			switch m := to.lookup(k, keys, recs); {
			case len(m) == 0:
				errs = append(errs, fmt.Sprintf("%s: %s %q is not in the bundle", where, r.bundlePath(), k))
			case len(m) > 1:
				errs = append(errs, fmt.Sprintf("%s: %s %s", where, r.bundlePath(), to.ambiguous(k, pick(recs, m))))
			}
		}
	})
	return errs
}
