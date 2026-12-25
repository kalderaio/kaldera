package lease

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"
)

// memStore is one Lease shared by the electors of a test; down cuts one identity off from it.
type memStore struct {
	mu   sync.Mutex
	rec  *Record
	rv   int
	down map[string]bool
}

type view struct {
	s  *memStore
	id string
}

func (v view) Get(context.Context) (Record, error) {
	v.s.mu.Lock()
	defer v.s.mu.Unlock()
	if v.s.down[v.id] {
		return Record{}, errors.New("unreachable")
	}
	if v.s.rec == nil {
		return Record{}, ErrNotFound
	}
	return *v.s.rec, nil
}

func (v view) Create(_ context.Context, r Record) (Record, error) {
	v.s.mu.Lock()
	defer v.s.mu.Unlock()
	if v.s.rec != nil {
		return Record{}, ErrConflict
	}
	v.s.rv++
	r.ResourceVersion = strconv.Itoa(v.s.rv)
	v.s.rec = &r
	return r, nil
}

func (v view) Update(_ context.Context, r Record) (Record, error) {
	v.s.mu.Lock()
	defer v.s.mu.Unlock()
	if v.s.down[v.id] {
		return Record{}, errors.New("unreachable")
	}
	if v.s.rec == nil || v.s.rec.ResourceVersion != r.ResourceVersion {
		return Record{}, ErrConflict
	}
	v.s.rv++
	r.ResourceVersion = strconv.Itoa(v.s.rv)
	v.s.rec = &r
	return r, nil
}

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func pair() (*memStore, *clock, *Elector, *Elector) {
	s := &memStore{down: map[string]bool{}}
	c := &clock{t: time.Date(2026, 12, 5, 0, 0, 0, 0, time.UTC)}
	a := &Elector{Store: view{s, "a"}, Identity: "a", now: c.now}
	b := &Elector{Store: view{s, "b"}, Identity: "b", now: c.now}
	return s, c, a, b
}

// run advances the clock by step, stepping every elector that is alive, and fails if two ever lead at once.
func run(t *testing.T, c *clock, d, step time.Duration, alive ...*Elector) {
	t.Helper()
	for end := c.t.Add(d); c.t.Before(end); c.t = c.t.Add(step) {
		for _, e := range alive {
			e.Step(context.Background())
		}
		leaders := 0
		for _, e := range alive {
			if e.Leader() {
				leaders++
			}
		}
		if leaders > 1 {
			t.Fatalf("%d leaders at %s", leaders, c.t)
		}
	}
}

func TestOneLeaderAndItKeepsLeading(t *testing.T) {
	_, c, a, b := pair()
	run(t, c, time.Minute, time.Second, a, b)
	if !a.Leader() || b.Leader() {
		t.Fatalf("leaders a=%v b=%v; want the first to create the lease to keep it", a.Leader(), b.Leader())
	}
}

func TestReleaseHandsOverAtTheNextPoll(t *testing.T) {
	_, c, a, b := pair()
	run(t, c, 10*time.Second, time.Second, a, b)
	a.Release(context.Background())
	if a.Leader() {
		t.Fatal("a still leads after releasing")
	}
	b.Step(context.Background())
	if !b.Leader() {
		t.Fatal("b did not take a released lease at once")
	}
}

func TestFollowerTakesOverOnlyAfterTheDuration(t *testing.T) {
	_, c, a, b := pair()
	run(t, c, 10*time.Second, time.Second, a, b)
	// a stops (crashed): b must wait out the lease from when it last saw it change.
	run(t, c, 14*time.Second, time.Second, b)
	if b.Leader() {
		t.Fatal("b took over before the lease expired")
	}
	run(t, c, 3*time.Second, time.Second, b)
	if !b.Leader() {
		t.Fatal("b did not take over an expired lease")
	}
}

func TestCutOffLeaderStepsDownBeforeAnotherLeads(t *testing.T) {
	s, c, a, b := pair()
	run(t, c, 10*time.Second, time.Second, a, b)
	s.down["a"] = true
	run(t, c, 30*time.Second, time.Second, a, b) // fails on any overlap
	if a.Leader() || !b.Leader() {
		t.Fatalf("leaders a=%v b=%v; want b after a lost the API", a.Leader(), b.Leader())
	}
	s.down["a"] = false
	run(t, c, 30*time.Second, time.Second, a, b)
	if a.Leader() || !b.Leader() {
		t.Fatal("a took the lease back from a live leader")
	}
}

func TestNilElectorAlwaysLeads(t *testing.T) {
	var e *Elector
	if !e.Leader() {
		t.Fatal("a nil elector must lead")
	}
	e.Release(context.Background())
	e.Run(context.Background())
}

func TestOnChange(t *testing.T) {
	_, c, a, b := pair()
	var got []bool
	a.OnChange = func(v bool) { got = append(got, v) }
	run(t, c, 5*time.Second, time.Second, a, b)
	a.Release(context.Background())
	if len(got) != 2 || !got[0] || got[1] {
		t.Fatalf("OnChange calls %v, want [true false]", got)
	}
}

func TestKubeStore(t *testing.T) {
	var mu sync.Mutex
	var stored *leaseObject
	rv := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		const base = "/apis/coordination.k8s.io/v1/namespaces/ns/leases"
		var in leaseObject
		if r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(&in)
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == base+"/qc":
			if stored == nil {
				w.WriteHeader(http.StatusNotFound)
				return
			}
		case r.Method == http.MethodPost && r.URL.Path == base:
			if stored != nil {
				w.WriteHeader(http.StatusConflict)
				return
			}
			stored = &in
		case r.Method == http.MethodPut && r.URL.Path == base+"/qc":
			if stored == nil || in.Metadata.ResourceVersion != stored.Metadata.ResourceVersion {
				w.WriteHeader(http.StatusConflict)
				return
			}
			stored = &in
		default:
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if r.Method != http.MethodGet {
			rv++
			stored.Metadata.ResourceVersion = strconv.Itoa(rv)
		}
		_ = json.NewEncoder(w).Encode(stored)
	}))
	defer srv.Close()
	k := &Kube{Base: srv.URL, Namespace: "ns", Name: "qc", HTTP: srv.Client(), Token: func() (string, error) { return "tok", nil }}
	ctx := context.Background()
	if _, err := k.Get(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get of a missing lease: %v", err)
	}
	now := time.Date(2026, 12, 5, 1, 2, 3, 456789000, time.UTC)
	r, err := k.Create(ctx, Record{Holder: "a", DurationSeconds: 15, AcquireTime: now, RenewTime: now})
	if err != nil || r.Holder != "a" || r.ResourceVersion != "1" || !r.RenewTime.Equal(now) {
		t.Fatalf("create: %+v %v", r, err)
	}
	if _, err := k.Create(ctx, Record{Holder: "b"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("second create: %v", err)
	}
	stale := r
	r.Holder = "b"
	if r, err = k.Update(ctx, r); err != nil || r.Holder != "b" {
		t.Fatalf("update: %+v %v", r, err)
	}
	if _, err := k.Update(ctx, stale); !errors.Is(err, ErrConflict) {
		t.Fatalf("stale update: %v", err)
	}
	e := &Elector{Store: k, Identity: "b"}
	e.Step(ctx)
	if !e.Leader() {
		t.Fatal("holder b did not renew through the API")
	}
}
