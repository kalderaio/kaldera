package events

import (
	"encoding/json"
	"testing"
)

func typesEnv(t *testing.T) *env { return setup(t) }

const adminTok = "admin-000000000000"

func TestEventTypesAdministration(t *testing.T) {
	e := typesEnv(t)
	hot := map[string]any{"code": "hybrid", "name_en": " Hybrid ", "color": "#AB12CD", "observation": "earthquake"}

	// Only an administrator changes the vocabulary.
	if c, _, _ := e.do("POST", "/v1/event-types", seismo, hot); c != 403 {
		t.Fatalf("seismologist create: %d", c)
	}
	c, _, b := e.do("POST", "/v1/event-types", adminTok, hot)
	var got Type
	json.Unmarshal(b, &got)
	if c != 201 || got.Code != "HYBRID" || got.NameEN != "Hybrid" || got.NameID != "Hybrid" || got.Color != "#ab12cd" || !got.Active || got.Sort <= 150 {
		t.Fatalf("create: %d %s", c, b)
	}
	if c, _, _ := e.do("POST", "/v1/event-types", adminTok, hot); c != 409 {
		t.Fatalf("duplicate: %d", c)
	}
	for _, bad := range []map[string]any{
		{"code": "9X", "name_en": "x", "color": "#000000"},
		{"code": "X", "name_en": "", "color": "#000000"},
		{"code": "X", "name_en": "x", "color": "red"},
		{"code": "X", "name_en": "x", "color": "#000000", "observation": "Not Valid"},
	} {
		if c, _, b := e.do("POST", "/v1/event-types", adminTok, bad); c != 400 {
			t.Errorf("%v: %d %s", bad, c, b)
		}
	}

	// The new type can be picked at once.
	if c, _, b := e.do("POST", "/v1/events", seismo, input("2026-11-28T01:00:00Z", "HYBRID")); c != 201 {
		t.Fatalf("event with the new type: %d %s", c, b)
	}

	// Renamed and deactivated: the code stays, events keep it, new events may not use it.
	upd := map[string]any{"name_en": "Hybrid event", "name_id": "Hibrid", "color": "#112233", "sort": 15, "active": false}
	if c, _, b := e.do("PUT", "/v1/event-types/HYBRID", adminTok, upd); c != 200 {
		t.Fatalf("update: %d %s", c, b)
	}
	if c, _, _ := e.do("PUT", "/v1/event-types/HYBRID", adminTok, map[string]any{"code": "HYB", "name_en": "x", "color": "#000000"}); c != 400 {
		t.Fatalf("changing the code: %d", c)
	}
	if c, _, _ := e.do("PUT", "/v1/event-types/NOPE", adminTok, upd); c != 404 {
		t.Fatalf("unknown code: %d", c)
	}
	if c, _, _ := e.do("POST", "/v1/events", seismo, input("2026-11-28T02:00:00Z", "HYBRID")); c != 400 {
		t.Fatalf("inactive type accepted: %d", c)
	}

	// A type in use is never deleted; an unused one is.
	if c, _, _ := e.do("DELETE", "/v1/event-types/HYBRID", adminTok, nil); c != 409 {
		t.Fatalf("delete in use: %d", c)
	}
	if c, _, _ := e.do("DELETE", "/v1/event-types/SOUND", adminTok, nil); c != 204 {
		t.Fatalf("delete unused: %d", c)
	}
	// The detector's AUTO stays usable.
	if c, _, _ := e.do("PUT", "/v1/event-types/AUTO", adminTok, map[string]any{"name_en": "Automatic", "color": "#495057", "sort": 150, "active": false}); c != 400 {
		t.Fatalf("deactivating AUTO: %d", c)
	}
	if c, _, _ := e.do("DELETE", "/v1/event-types/AUTO", adminTok, nil); c != 400 {
		t.Fatalf("deleting AUTO: %d", c)
	}

	// Reordering: the listed codes first, the rest after in their old order.
	c, _, b = e.do("PUT", "/v1/event-types/order", adminTok, map[string]any{"codes": []string{"MP", "VTA"}})
	var ord struct{ Types []Type }
	json.Unmarshal(b, &ord)
	if c != 200 || ord.Types[0].Code != "MP" || ord.Types[1].Code != "VTA" || ord.Types[2].Code != "HYBRID" || ord.Types[3].Code != "VTB" {
		t.Fatalf("reorder: %d %s", c, b)
	}
	if c, _, _ := e.do("PUT", "/v1/event-types/order", adminTok, map[string]any{"codes": []string{"MP", "MP"}}); c != 400 {
		t.Fatalf("duplicate in order: %d", c)
	}

	// Usage counts and the change history, for any reader.
	c, _, b = e.do("GET", "/v1/event-types/usage", viewer, nil)
	var u struct{ Counts map[string]int }
	json.Unmarshal(b, &u)
	if c != 200 || u.Counts["HYBRID"] != 1 {
		t.Fatalf("usage: %d %s", c, b)
	}
	c, _, b = e.do("GET", "/v1/event-types/changes", viewer, nil)
	var ch struct{ Changes []TypeChange }
	json.Unmarshal(b, &ch)
	if c != 200 || len(ch.Changes) != 4 || ch.Changes[0].Action != "reorder" || ch.Changes[3].Action != "create" || ch.Changes[3].Actor != "adm" {
		t.Fatalf("changes: %d %s", c, b)
	}
}
