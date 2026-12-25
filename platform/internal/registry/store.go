package registry

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

var ErrNotFound = errors.New("not found")

// ErrInvalid is returned when a request breaks a rule. The message says which rule.
var ErrInvalid = errors.New("invalid request")

// Store holds the network document and applies every change to a copy first. A change is committed only when the
// copy validates and the backend stored it on top of the version the copy was made from.
//
// With a shared backend (PostgreSQL) several replicas run side by side: each checks the stored version before
// serving a read, and a write that lost a race to another replica is reapplied to the newer document.
type Store struct {
	mu      sync.RWMutex
	doc     *wire.NetworkDocument
	version int64
	backend Backend
	blobs   Blobs
	now     func() time.Time
	// onCommit runs after each committed change, with the document before and after it, while writes wait.
	onCommit func(prev, next *wire.NetworkDocument)
}

const storeTimeout = 10 * time.Second

// OpenStore keeps state in dataDir (network.json and blobs/), for one replica: development and tests.
func OpenStore(seedPath, dataDir string) (*Store, error) {
	if err := os.MkdirAll(filepath.Join(dataDir, "blobs"), 0o750); err != nil {
		return nil, err
	}
	return Open(context.Background(), seedPath, &FileBackend{Path: filepath.Join(dataDir, "network.json")},
		DirBlobs{Dir: filepath.Join(dataDir, "blobs")})
}

// Open loads the document from backend, storing the seed first if the backend is empty. Replicas starting together
// may race to seed; one wins and the rest load its document.
func Open(ctx context.Context, seedPath string, backend Backend, blobs Blobs) (*Store, error) {
	s := &Store{backend: backend, blobs: blobs, now: time.Now}
	doc, v, found, err := backend.Load(ctx)
	if err != nil {
		return nil, err
	}
	if !found {
		seed, err := Load(seedPath)
		if err != nil {
			return nil, err
		}
		v, err = backend.Commit(ctx, 0, seed)
		switch {
		case err == nil:
			doc = seed
		case errors.Is(err, errConflict):
			if doc, v, _, err = backend.Load(ctx); err != nil {
				return nil, err
			}
		default:
			return nil, err
		}
	}
	if err := Validate(doc); err != nil {
		return nil, fmt.Errorf("registry: stored document: %w", err)
	}
	s.doc, s.version = doc, v
	return s, nil
}

// Ping is the readiness check.
func (s *Store) Ping(ctx context.Context) error { return s.backend.Ping(ctx) }

func (s *Store) Close() { s.backend.Close() }

// refreshLocked reloads the document if another replica committed since it was loaded. The caller holds s.mu.
func (s *Store) refreshLocked(ctx context.Context) error {
	v, err := s.backend.Version(ctx)
	if err != nil || v == s.version {
		return err
	}
	doc, v, _, err := s.backend.Load(ctx)
	if err != nil {
		return err
	}
	s.doc, s.version = doc, v
	return nil
}

// current returns the latest document. It must not be modified. If the backend cannot be reached, it returns
// the last document loaded along with the error.
func (s *Store) current() (*wire.NetworkDocument, error) {
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	s.mu.Lock()
	defer s.mu.Unlock()
	err := s.refreshLocked(ctx)
	return s.doc, err
}

// Snapshot returns a deep copy of the latest document. Callers may modify it freely.
func (s *Store) Snapshot() (*wire.NetworkDocument, error) {
	doc, err := s.current()
	if err != nil {
		return nil, fmt.Errorf("registry state unavailable: %w", err)
	}
	return cloneDoc(doc)
}

// SetClock replaces the time source. Tests use it to make hashes and timestamps repeatable.
func (s *Store) SetClock(now func() time.Time) { s.now = now }

// mutate runs fn on a copy of the latest document under the backend's write lock, appends a change-log entry,
// validates the copy and commits it. fn returns the change-log summary. On any error nothing changes.
func (s *Store) mutate(actor, objectType, objectID, kind, detail string, fn func(d *wire.NetworkDocument) (string, error)) (wire.ObjectEvent, error) {
	return s.mutateWith(actor, objectType, objectID, kind, detail, nil, fn)
}

// mutateWith is mutate with a hook that fills the event's other fields (its files, what it corrects) before it is
// hashed.
func (s *Store) mutateWith(actor, objectType, objectID, kind, detail string, decorate func(e *wire.ObjectEvent), fn func(d *wire.NetworkDocument) (string, error)) (wire.ObjectEvent, error) {
	ctx, cancel := context.WithTimeout(context.Background(), storeTimeout)
	defer cancel()
	s.mu.Lock()
	defer s.mu.Unlock()

	var ev wire.ObjectEvent
	var prev *wire.NetworkDocument
	var changeErr error // the change itself was refused, as opposed to the backend failing
	next, v, err := s.backend.Update(ctx, s.doc, s.version, func(latest *wire.NetworkDocument) (*wire.NetworkDocument, error) {
		prev = latest
		draft, err := cloneDoc(latest)
		if err != nil {
			return nil, err
		}
		summary, err := fn(draft)
		if err != nil {
			changeErr = err
			return nil, err
		}
		ev = wire.ObjectEvent{
			ID:         newID("evt"),
			At:         s.now().UTC(),
			Actor:      actor,
			ObjectType: objectType,
			ObjectID:   objectID,
			Kind:       kind,
			Summary:    summary,
			Detail:     detail,
		}
		if decorate != nil {
			decorate(&ev)
		}
		ev.PrevHash = lastHash(draft.Events)
		ev.Hash = hashEvent(ev)
		draft.Events = append(draft.Events, ev)
		if err := Validate(draft); err != nil {
			changeErr = fmt.Errorf("%w: %v", ErrInvalid, err)
			return nil, changeErr
		}
		return draft, nil
	})
	if err != nil {
		if changeErr != nil {
			return wire.ObjectEvent{}, changeErr
		}
		return wire.ObjectEvent{}, fmt.Errorf("persist: %w", err)
	}
	s.doc, s.version = next, v
	if s.onCommit != nil {
		s.onCommit(prev, next)
	}
	return ev, nil
}

// OnCommit sets a function to run after each committed change. Set it before the store is used.
func (s *Store) OnCommit(fn func(prev, next *wire.NetworkDocument)) { s.onCommit = fn }

// Changes returns change-log entries, newest first. If objectID is set, only that object's entries are returned.
func (s *Store) Changes(objectID string, limit int) []wire.ObjectEvent {
	doc, _ := s.current() // on a backend error, the last document loaded
	out := make([]wire.ObjectEvent, 0)
	for i := len(doc.Events) - 1; i >= 0 && len(out) < limit; i-- {
		e := doc.Events[i]
		if objectID != "" && e.ObjectID != objectID {
			continue
		}
		out = append(out, e)
	}
	return out
}

// VerifyChain checks every hash and link in the change log. It returns the index of the first broken entry, or -1.
func (s *Store) VerifyChain() (int, error) {
	doc, err := s.current()
	if err != nil {
		return -1, err
	}
	return verifyChain(doc.Events)
}

func verifyChain(events []wire.ObjectEvent) (int, error) {
	prev := ""
	for i, e := range events {
		if e.PrevHash != prev {
			return i, fmt.Errorf("entry %s: previous hash does not match", e.ID)
		}
		if hashEvent(e) != e.Hash {
			return i, fmt.Errorf("entry %s: hash does not match its content", e.ID)
		}
		prev = e.Hash
	}
	return -1, nil
}

func lastHash(events []wire.ObjectEvent) string {
	if len(events) == 0 {
		return ""
	}
	return events[len(events)-1].Hash
}

// hashEvent hashes an entry with its own hash cleared. Field order is fixed by the struct, so the result is stable.
func hashEvent(e wire.ObjectEvent) string {
	e.Hash, e.ObjectName = "", ""
	b, _ := json.Marshal(e)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func cloneDoc(d *wire.NetworkDocument) (*wire.NetworkDocument, error) {
	b, err := json.Marshal(d)
	if err != nil {
		return nil, err
	}
	var out wire.NetworkDocument
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// newID returns a prefixed random identifier. Identifiers are opaque; their prefix names the kind.
func newID(prefix string) string {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err) // the system random source failing is not something to continue from
	}
	return prefix + "-" + hex.EncodeToString(b[:])
}
