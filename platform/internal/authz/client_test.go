package authz

import (
	"context"
	"fmt"
	"math/rand/v2"
	"net/http"
	"os"
	"testing"
	"time"
)

// newTestClient returns a client on a new store with the model, deleted at the end of the test. It skips unless
// TEST_OPENFGA_URL names an OpenFGA server (scripts start one in the local stack).
func newTestClient(t *testing.T) *Client {
	t.Helper()
	u := os.Getenv("TEST_OPENFGA_URL")
	if u == "" {
		t.Skip("TEST_OPENFGA_URL not set")
	}
	c := NewClient(u, fmt.Sprintf("test-%d", rand.Uint64()), os.Getenv("TEST_OPENFGA_TOKEN"))
	store, _, err := c.Bootstrap(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = c.do(context.Background(), http.MethodDelete, "/stores/"+store, nil, nil) })
	return c
}

func TestModelOnOpenFGA(t *testing.T) {
	runModelTests(t, func(t *testing.T, tuples []Tuple, now *time.Time) Backend {
		c := newTestClient(t)
		ctx := context.Background()
		for len(tuples) > 0 {
			n := min(len(tuples), maxWrites)
			if err := c.Write(ctx, tuples[:n], nil); err != nil {
				t.Fatal(err)
			}
			tuples = tuples[n:]
		}
		c.Now = func() time.Time { return *now }
		return c
	})
}

func TestClientAgainstOpenFGA(t *testing.T) {
	c := newTestClient(t)
	ctx := context.Background()
	store, model, err := c.Bootstrap(ctx)
	if err != nil {
		t.Fatal(err)
	}
	again := NewClient(c.URL, c.StoreName, c.Token)
	if s, m, err := again.Bootstrap(ctx); err != nil || s != store || m != model {
		t.Fatalf("bootstrap is not idempotent: %s %s %v (first %s %s)", s, m, err, store, model)
	}
	if err := NewClient(c.URL, "no-such-store-here", "").Ready(ctx); err == nil {
		t.Error("ready without a store")
	}

	soon := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	later := soon.Add(24 * time.Hour)
	member := Tuple{User: "user:ivy@x.test", Relation: "member", Object: "group:interns", ValidUntil: &soon}
	grants := []Tuple{
		{User: Platform, Relation: "parent", Object: "volcano:v1"},
		{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		{User: "group:interns#member", Relation: "viewer", Object: "volcano:v1"},
		member,
	}
	if err := again.Write(ctx, grants, nil); err != nil {
		t.Fatal(err)
	}
	if err := again.Write(ctx, grants, nil); err != nil {
		t.Fatalf("writing the same tuples again: %v", err)
	}
	member.ValidUntil = &later
	if err := again.Write(ctx, []Tuple{member}, nil); err != nil {
		t.Fatalf("changing an expiry: %v", err)
	}
	got, err := again.Read(ctx, Filter{Object: "group:interns", Relation: "member"})
	if err != nil || len(got) != 1 || got[0].ValidUntil == nil || !got[0].ValidUntil.Equal(later) {
		t.Fatalf("read = %+v, %v", got, err)
	}
	if ok, err := again.Check(ctx, Query{User: "user:ivy@x.test", Relation: "viewer", Object: "station:ST01"}); !ok || err != nil {
		t.Errorf("check: %v %v", ok, err)
	}
	again.Now = func() time.Time { return later.Add(time.Second) }
	if ok, _ := again.Check(ctx, Query{User: "user:ivy@x.test", Relation: "viewer", Object: "station:ST01"}); ok {
		t.Error("an expired membership still grants")
	}
	again.Now = time.Now

	qs := make([]Query, 120)
	for i := range qs {
		qs[i] = Query{User: "user:ivy@x.test", Relation: "viewer", Object: fmt.Sprintf("station:S%03d", i)}
	}
	qs[77].Object = "station:ST01"
	res, err := again.BatchCheck(ctx, qs)
	if err != nil {
		t.Fatal(err)
	}
	for i, ok := range res {
		if ok != (i == 77) {
			t.Errorf("batch %d = %v", i, ok)
		}
	}
	if objs, err := again.ListObjects(ctx, "user:ivy@x.test", "viewer", "station"); err != nil || len(objs) != 1 || objs[0] != "station:ST01" {
		t.Errorf("list = %v, %v", objs, err)
	}
	if err := again.Write(ctx, nil, []Tuple{member, {User: "user:nobody@x.test", Relation: "member", Object: "group:interns"}}); err != nil {
		t.Fatalf("delete: %v", err)
	}
	if got, _ := again.Read(ctx, Filter{Object: "group:interns"}); len(got) != 0 {
		t.Errorf("after delete: %+v", got)
	}
	if err := again.Write(ctx, []Tuple{{User: "user:a@x.test", Relation: "device", Object: "station:ST01"}}, nil); err == nil {
		t.Error("a tuple the model refuses was written")
	}
}
