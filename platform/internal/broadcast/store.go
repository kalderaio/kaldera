package broadcast

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"time"
)

// A kind is one collection: its table and the columns a stored document is found by. Every collection keeps whole
// documents; the columns are copies of fields, for lookups and order.
type kind struct {
	table string
	cols  []string
	// order, when set, is the column a list is sorted by, newest first.
	order string
	index func(v any) map[string]string
}

func noIndex(any) map[string]string { return nil }

var (
	kContacts = kind{table: "broadcast_contacts", cols: []string{"org_id"}, index: func(v any) map[string]string {
		return map[string]string{"org_id": v.(*Contact).OrganisationID}
	}}
	kOrgs         = kind{table: "broadcast_organisations", index: noIndex}
	kGroups       = kind{table: "broadcast_groups", index: noIndex}
	kSuppressions = kind{table: "broadcast_suppressions", index: noIndex}
	kDismissed    = kind{table: "broadcast_dismissed", index: noIndex}
	kHistory      = kind{table: "broadcast_history", cols: []string{"contact_id", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		h := v.(*History)
		return map[string]string{"contact_id": h.ContactID, "sort_at": stamp(h.At) + " " + h.ID}
	}}
	kTemplates  = kind{table: "broadcast_templates", index: noIndex}
	kChannels   = kind{table: "broadcast_channels", index: noIndex}
	kSettings   = kind{table: "broadcast_settings", index: noIndex}
	kBroadcasts = kind{table: "broadcast_broadcasts", cols: []string{"phase", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		b := v.(*Broadcast)
		return map[string]string{"phase": b.Phase, "sort_at": stamp(b.CreatedAt) + " " + b.ID}
	}}
	kRecipients = kind{table: "broadcast_recipients", cols: []string{"broadcast_id", "contact_id", "state", "due", "ref", "addr", "sort_at"}, order: "sort_at",
		index: func(v any) map[string]string {
			r := v.(*Recipient)
			due := ""
			if r.X.State != stDone && !r.X.Due.IsZero() {
				due = stamp(r.X.Due)
			}
			return map[string]string{"broadcast_id": r.BroadcastID, "contact_id": r.ContactID, "state": r.X.State, "due": due, "ref": r.X.Ref,
				"addr": addrKey(r.Channel, r.Address), "sort_at": stamp(r.CreatedAt) + " " + r.ID}
		}}
	kReplies = kind{table: "broadcast_replies", cols: []string{"broadcast_id", "contact_id", "sort_at"}, order: "sort_at", index: func(v any) map[string]string {
		r := v.(*Reply)
		return map[string]string{"broadcast_id": r.BroadcastID, "contact_id": r.ContactID, "sort_at": stamp(r.ReceivedAt) + " " + r.ID}
	}}
	kDaily = kind{table: "broadcast_daily", index: noIndex}
)

// stamp is a time that sorts as text.
func stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

// query selects documents: where holds column values that must match; before (on the kind's order column) and
// limit page through newest first. dueBy instead selects the documents whose due column is set and not after it,
// soonest first.
type query struct {
	where  map[string]string
	before string
	limit  int
	dueBy  string
}

// tx is one transaction. Its methods panic with a storeError when storage fails, which the request handler turns
// into a 503 after the transaction is rolled back.
type tx interface {
	get(k kind, id string, out any) bool
	list(k kind, q query, out any)
	put(k kind, id string, v any)
	del(k kind, ids ...string)
}

// Store runs transactions. Writes are serialised among every replica (an advisory lock in PostgreSQL): the rules
// span many documents (a merge, a recipient snapshot, a STOP reply), and changes are small.
type Store interface {
	Read(ctx context.Context, fn func(tx) error) error
	Write(ctx context.Context, fn func(tx) error) error
	Ping(ctx context.Context) error
}

type storeError struct{ err error }

func (e storeError) Error() string { return "broadcast: storage: " + e.err.Error() }

// MemoryStore keeps everything in memory, for tests and for running without a database.
type MemoryStore struct {
	mu   sync.RWMutex
	data map[string]map[string]memDoc
}

type memDoc struct {
	doc   []byte
	index map[string]string
}

func NewMemoryStore() *MemoryStore { return &MemoryStore{data: map[string]map[string]memDoc{}} }

func (m *MemoryStore) Ping(context.Context) error { return nil }

func (m *MemoryStore) Read(_ context.Context, fn func(tx) error) error {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return fn(&memTx{base: m.data})
}

func (m *MemoryStore) Write(_ context.Context, fn func(tx) error) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t := &memTx{base: m.data, changes: map[string]map[string]*memDoc{}}
	if err := fn(t); err != nil {
		return err
	}
	for table, docs := range t.changes {
		if m.data[table] == nil {
			m.data[table] = map[string]memDoc{}
		}
		for id, d := range docs {
			if d == nil {
				delete(m.data[table], id)
			} else {
				m.data[table][id] = *d
			}
		}
	}
	return nil
}

// memTx reads through its own uncommitted changes (nil marks a deletion) to the committed data.
type memTx struct {
	base    map[string]map[string]memDoc
	changes map[string]map[string]*memDoc
}

func (t *memTx) lookup(table, id string) (memDoc, bool) {
	if c, ok := t.changes[table][id]; ok {
		if c == nil {
			return memDoc{}, false
		}
		return *c, true
	}
	d, ok := t.base[table][id]
	return d, ok
}

func (t *memTx) get(k kind, id string, out any) bool {
	d, ok := t.lookup(k.table, id)
	if !ok {
		return false
	}
	mustUnmarshal(d.doc, out)
	return true
}

func (t *memTx) list(k kind, q query, out any) {
	ids := map[string]bool{}
	for id := range t.base[k.table] {
		ids[id] = true
	}
	for id := range t.changes[k.table] {
		ids[id] = true
	}
	var docs []memDoc
	for id := range ids {
		d, ok := t.lookup(k.table, id)
		if !ok || !matchIndex(d.index, q.where) || (q.before != "" && d.index[k.order] >= q.before) {
			continue
		}
		if q.dueBy != "" && (d.index["due"] == "" || d.index["due"] > q.dueBy) {
			continue
		}
		docs = append(docs, d)
	}
	sort.Slice(docs, func(i, j int) bool {
		if q.dueBy != "" {
			if docs[i].index["due"] != docs[j].index["due"] {
				return docs[i].index["due"] < docs[j].index["due"]
			}
			return docs[i].index["sort_at"] < docs[j].index["sort_at"]
		}
		if k.order != "" {
			return docs[i].index[k.order] > docs[j].index[k.order]
		}
		return string(docs[i].doc) < string(docs[j].doc)
	})
	if q.limit > 0 && len(docs) > q.limit {
		docs = docs[:q.limit]
	}
	raw := make([]json.RawMessage, len(docs))
	for i, d := range docs {
		raw[i] = d.doc
	}
	b, _ := json.Marshal(raw)
	mustUnmarshal(b, out)
}

func matchIndex(have, want map[string]string) bool {
	for k, v := range want {
		if have[k] != v {
			return false
		}
	}
	return true
}

func (t *memTx) put(k kind, id string, v any) {
	if t.changes == nil {
		panic(storeError{errors.New("write in a read transaction")})
	}
	b, err := json.Marshal(v)
	if err != nil {
		panic(storeError{err})
	}
	if t.changes[k.table] == nil {
		t.changes[k.table] = map[string]*memDoc{}
	}
	t.changes[k.table][id] = &memDoc{doc: b, index: k.index(v)}
}

func (t *memTx) del(k kind, ids ...string) {
	if t.changes == nil {
		panic(storeError{errors.New("write in a read transaction")})
	}
	if t.changes[k.table] == nil {
		t.changes[k.table] = map[string]*memDoc{}
	}
	for _, id := range ids {
		t.changes[k.table][id] = nil
	}
}

func mustUnmarshal(b []byte, out any) {
	if err := json.Unmarshal(b, out); err != nil {
		panic(storeError{fmt.Errorf("decode: %w", err)})
	}
}
