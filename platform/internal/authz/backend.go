package authz

import (
	"context"
	"errors"
	"time"
)

// Tuple is one relationship: User has Relation on Object, while its condition (if any) holds.
type Tuple struct {
	User     string `json:"user"`
	Relation string `json:"relation"`
	Object   string `json:"object"`
	// ValidUntil, when set, is the valid_until condition: the tuple holds only before that time.
	ValidUntil *time.Time `json:"valid_until,omitempty"`
}

type Query struct {
	User     string
	Relation string
	Object   string
}

// Filter selects tuples to read. Object is "type:id", or "type:" for every object of a type (then User is needed).
type Filter struct {
	User     string
	Relation string
	Object   string
}

// Backend stores tuples and evaluates the model: OpenFGA (Client) or, in tests, Fake. Every evaluation uses the
// current time for the valid_until condition. Writes are idempotent: writing a tuple that exists, or deleting one
// that does not, is not an error. A tuple that exists with a different expiry is replaced.
type Backend interface {
	Check(ctx context.Context, q Query) (bool, error)
	BatchCheck(ctx context.Context, qs []Query) ([]bool, error)
	ListObjects(ctx context.Context, user, relation, typ string) ([]string, error)
	Read(ctx context.Context, f Filter) ([]Tuple, error)
	Write(ctx context.Context, writes, deletes []Tuple) error
	Ready(ctx context.Context) error
}

var (
	// ErrUnavailable is returned when the authorization service cannot be reached or is not set up; callers deny.
	ErrUnavailable = errors.New("authz: authorization service unavailable")
	// ErrInvalid is a tuple or query the model does not allow.
	ErrInvalid = errors.New("authz: not allowed by the model")
)

func conditionContext(now time.Time) map[string]any {
	return map[string]any{"current_time": now.UTC().Format(time.RFC3339Nano)}
}
