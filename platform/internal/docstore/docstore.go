// Package docstore keeps a service's records as whole documents in collections, with serialised writes: PostgreSQL in
// a deployment, memory in tests and when no database is configured. Both behave the same; docstore_test.go runs every
// check against both.
//
// Methods of a transaction panic with an Error when storage fails, so rules read as plain statements. The store rolls
// the transaction back and returns that Error from Read or Write; any other panic goes on after the rollback.
package docstore

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

// Kind is one collection. Its names go into SQL as they are: they are constants of the service, never input.
type Kind struct {
	Table string
	// Cols are copies of the document's fields that it is found and ordered by.
	Cols []string
	// Order, when set, is the column (one of Cols) a list is sorted by, newest first. Without it a list is in id order.
	Order string
	// Index reads the columns from a document; nil when there are none.
	Index func(v any) map[string]string
	// Frozen tells whether a stored document may no longer be changed or deleted. The database refuses it with
	// triggers; the memory store uses this to refuse it too.
	Frozen func(cols map[string]string) bool
}

func (k Kind) index(v any) map[string]string {
	if k.Index == nil {
		return nil
	}
	return k.Index(v)
}

// Query selects documents. The zero value selects all of them.
type Query struct {
	// Where holds the column values that must match.
	Where map[string]string
	// Before, on the kind's order column, pages through newest first.
	Before string
	// From and To, on the kind's order column, bound it to [From, To).
	From, To string
	Limit    int
	// Due selects instead the documents whose column is set and not after a time, soonest first.
	Due *Due
}

type Due struct{ Col, By string }

// Match selects by pairs of column and value, leaving out the pairs with an empty value.
func Match(pairs ...string) Query {
	q := Query{Where: map[string]string{}}
	for i := 0; i+1 < len(pairs); i += 2 {
		if pairs[i+1] != "" {
			q.Where[pairs[i]] = pairs[i+1]
		}
	}
	return q
}

func (q Query) Between(from, to time.Time) Query {
	q.From, q.To = Stamp(from), Stamp(to)
	return q
}

func (q Query) Top(n int) Query {
	q.Limit = n
	return q
}

// Stamp is a time that sorts as text.
func Stamp(t time.Time) string { return t.UTC().Format("2006-01-02T15:04:05.000000Z") }

type Tx interface {
	Get(k Kind, id string, out any) bool
	List(k Kind, q Query, out any)
	Put(k Kind, id string, v any)
	Del(k Kind, ids ...string)
}

// Store runs transactions. Writes are serialised among all replicas: rules span many documents (a dependency cycle, a
// signature, a recipient list), and the volume of changes is small.
//
// Read and Write return an Error when storage fails, also when a method of the transaction panicked with it, so a
// background job never has to recover from one.
type Store interface {
	Read(ctx context.Context, fn func(Tx) error) error
	Write(ctx context.Context, fn func(Tx) error) error
	Ping(ctx context.Context) error
}

// Error is a failure of the storage, not of the request.
type Error struct{ Err error }

func (e Error) Error() string { return "storage: " + e.Err.Error() }

func (e Error) Unwrap() error { return e.Err }

// ErrFrozen is the refusal to change a document its Kind calls Frozen.
var ErrFrozen = errors.New("the row is immutable")

// Fail panics with an Error when err is not nil.
func Fail(err error) {
	if err != nil {
		panic(Error{err})
	}
}

// call runs fn and turns a storage failure inside it into its error.
func call(fn func(Tx) error, t Tx) (err error) {
	defer func() {
		switch e := recover().(type) {
		case nil:
		case Error:
			err = e
		default:
			panic(e)
		}
	}()
	return fn(t)
}

// Run runs fn in a transaction of through (a store's Read or Write) and panics with an Error when that fails, for
// request handlers: the api package answers it with 503.
func Run[T any](ctx context.Context, through func(context.Context, func(T) error) error, fn func(T)) {
	err := through(ctx, func(t T) error {
		fn(t)
		return nil
	})
	if err != nil {
		var failed Error
		if errors.As(err, &failed) {
			panic(failed)
		}
		panic(Error{err})
	}
}

// Get reads one document; false when there is none.
func Get[T any](t Tx, k Kind, id string) (*T, bool) {
	var x T
	if id == "" || !t.Get(k, id, &x) {
		return nil, false
	}
	return &x, true
}

func decode(b []byte, out any) {
	if err := json.Unmarshal(b, out); err != nil {
		panic(Error{fmt.Errorf("decode: %w", err)})
	}
}

func decodeList(docs []json.RawMessage, out any) {
	if docs == nil {
		docs = []json.RawMessage{}
	}
	b, err := json.Marshal(docs)
	Fail(err)
	decode(b, out)
}
