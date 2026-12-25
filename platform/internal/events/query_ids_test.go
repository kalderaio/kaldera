package events

import (
	"slices"
	"strings"
	"testing"
	"time"
)

func TestIDsParam(t *testing.T) {
	ok := "0b9e3c2a-6f39-4c51-9a55-2d2f6a0e9a10,7c1f3d0e-2b8a-4a0e-8f3e-6a1b2c3d4e5f"
	ids, err := idsParam(ok)
	if err != nil || len(ids) != 2 {
		t.Fatalf("ids %v, %v", ids, err)
	}
	if ids, err := idsParam(""); err != nil || ids != nil {
		t.Fatalf("empty: %v, %v", ids, err)
	}
	if _, err := idsParam("not-an-id"); err == nil {
		t.Error("a malformed id is accepted")
	}
	many := strings.Repeat("0b9e3c2a-6f39-4c51-9a55-2d2f6a0e9a10,", maxListIDs) + "0b9e3c2a-6f39-4c51-9a55-2d2f6a0e9a10"
	if _, err := idsParam(many); err == nil {
		t.Errorf("more than %d ids are accepted", maxListIDs)
	}
}

func TestQueryFilterIDs(t *testing.T) {
	now := time.Now()
	where, args := Query{Volcano: "v", Start: now.Add(-time.Hour), End: now, IDs: []string{"a"}, AnyTime: true}.filter()
	if slices.ContainsFunc(where, func(w string) bool { return strings.HasPrefix(w, "time") }) {
		t.Errorf("AnyTime keeps the window: %v", where)
	}
	if !slices.Contains(where, "id = ANY($3::uuid[])") || len(args) != 3 {
		t.Errorf("where %v args %v", where, args)
	}
	where, _ = Query{Volcano: "v", Start: now.Add(-time.Hour), End: now}.filter()
	if !slices.Contains(where, "time >= $3") || !slices.Contains(where, "time < $4") {
		t.Errorf("the window is lost: %v", where)
	}
}
