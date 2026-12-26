package obslog

import (
	"testing"
)

func boardBody(change func(b, spec map[string]any)) map[string]any {
	series := func(id, source, target string) map[string]any {
		return map[string]any{"id": id, "source": source, "target": target, "slot": 0, "style": "line", "transform": "none", "color": 1, "shift": 0}
	}
	spec := map[string]any{
		"range": map[string]any{"kind": "last", "days": 90}, "step": "auto", "marks": []any{"levels"},
		"lanes": []any{
			map[string]any{"id": "l1", "height": "medium", "scale": "value", "series": []any{series("s1", "quakes", "VTA")}},
			map[string]any{"id": "l2", "height": "medium", "scale": "value", "series": []any{series("s2", "tilt", "ST02")}},
		},
		"pair":  map[string]any{"a": "s2", "b": "s1", "lag": 3},
		"notes": []any{map[string]any{"id": "n1", "from": "2026-11-01T00:00:00Z", "to": "2026-11-03T00:00:00Z", "text": "Tilt leads the swarm", "by": "someone else"}},
	}
	b := map[string]any{"kind": "board", "title": "Unrest", "volcano": "testvolcano", "spec": spec}
	if change != nil {
		change(b, spec)
	}
	return b
}

func asTemplate(b, spec map[string]any) {
	b["kind"], b["volcano"] = "template", ""
	delete(spec, "notes")
}

func titles(v map[string]any) []string {
	out := []string{}
	for _, b := range v["boards"].([]any) {
		out = append(out, b.(map[string]any)["title"].(string))
	}
	return out
}

func TestBoardsArePrivateUntilShared(t *testing.T) {
	fx := newFixture(t)
	fx.refused(403, "forbidden", "POST", "/v1/boards", viewerTok, boardBody(nil))
	b := fx.must(201, "POST", "/v1/boards", observerTok, boardBody(nil))
	path := "/v1/boards/" + b["id"].(string)
	if b["name"] != "//obslog.openkaldera.org/boards/"+b["id"].(string) || b["version"] != 1.0 || b["can_edit"] != true || b["created_by"] != observer {
		t.Fatalf("created %v", b)
	}
	note := func(b map[string]any) map[string]any {
		return b["spec"].(map[string]any)["notes"].([]any)[0].(map[string]any)
	}
	if note(b)["by"] != observer {
		t.Fatalf("the note's author came from the body: %v", note(b))
	}
	fx.refused(404, "not found", "GET", path, reviewerTok, nil)
	fx.refused(404, "not found", "PUT", path, reviewerTok, boardBody(nil))
	fx.refused(404, "not found", "DELETE", path, reviewerTok, nil)
	if got := titles(fx.must(200, "GET", "/v1/boards", reviewerTok, nil)); len(got) != 0 {
		t.Fatalf("others see a private board: %v", got)
	}

	b["shared"] = true
	fx.must(200, "PUT", path, observerTok, b)
	if got := fx.must(200, "GET", path, viewerTok, nil); got["can_edit"] != false {
		t.Fatalf("a viewer may edit: %v", got)
	}
	fx.refused(409, "version 2", "PUT", path, observerTok, b)
	b["version"], b["title"] = 2, "Unrest, checked"
	fx.refused(403, "save a copy", "PUT", path, analystTok, b)
	fx.refused(403, "owner", "DELETE", path, analystTok, nil)
	got := fx.must(200, "PUT", path, reviewerTok, b)
	if got["created_by"] != observer || got["updated_by"] != reviewer || note(got)["by"] != observer {
		t.Fatalf("a reviewer's change: %v", got)
	}
	got["shared"] = false
	fx.refused(403, "private", "PUT", path, reviewerTok, got)
	got["shared"], got["volcano"] = true, "othervolcano"
	fx.refused(422, "save a copy", "PUT", path, observerTok, got)
	fx.must(204, "DELETE", path, reviewerTok, nil)
	fx.refused(404, "not found", "GET", path, observerTok, nil)
}

func TestTemplatesServeEveryVolcano(t *testing.T) {
	fx := newFixture(t)
	fx.refused(422, "no notes", "POST", "/v1/boards", observerTok, boardBody(func(b, _ map[string]any) { b["kind"], b["volcano"] = "template", "" }))
	tpl := fx.must(201, "POST", "/v1/boards", observerTok, boardBody(func(b, spec map[string]any) {
		asTemplate(b, spec)
		b["title"], b["shared"] = "House template", true
	}))
	fx.must(201, "POST", "/v1/boards", observerTok, boardBody(nil))
	fx.must(201, "POST", "/v1/boards", observerTok, boardBody(func(b, _ map[string]any) { b["title"], b["volcano"] = "Elsewhere", "othervolcano" }))
	if got := titles(fx.must(200, "GET", "/v1/boards?volcano=testvolcano", observerTok, nil)); len(got) != 2 {
		t.Fatalf("a volcano's list holds its boards and every template: %v", got)
	}
	if got := titles(fx.must(200, "GET", "/v1/boards?volcano=othervolcano", viewerTok, nil)); len(got) != 1 || got[0] != "House template" {
		t.Fatalf("others see the shared template only: %v", got)
	}
	tpl["kind"], tpl["volcano"] = "board", "testvolcano"
	fx.refused(422, "keeps its kind", "PUT", "/v1/boards/"+tpl["id"].(string), observerTok, tpl)
}

func TestBoardRules(t *testing.T) {
	fx := newFixture(t)
	lane := func(spec map[string]any, i int) map[string]any { return spec["lanes"].([]any)[i].(map[string]any) }
	first := func(spec map[string]any) map[string]any { return lane(spec, 0)["series"].([]any)[0].(map[string]any) }
	for msg, change := range map[string]func(b, spec map[string]any){
		"title is required":   func(b, _ map[string]any) { b["title"] = "  " },
		"kind must be":        func(b, _ map[string]any) { b["kind"] = "page" },
		"volcano is required": func(b, _ map[string]any) { b["volcano"] = "" },
		"range.days":          func(_, s map[string]any) { s["range"] = map[string]any{"kind": "last", "days": 367} },
		"range.from": func(_, s map[string]any) {
			s["range"] = map[string]any{"kind": "fixed", "from": "2026-11-01T00:00:00Z"}
		},
		"step must be":          func(_, s map[string]any) { s["step"] = "minute" },
		"marks must be":         func(_, s map[string]any) { s["marks"] = []any{"rumours"} },
		"every lane":            func(_, s map[string]any) { lane(s, 1)["id"] = "l1" },
		"from 1 to 8 series":    func(_, s map[string]any) { lane(s, 1)["series"] = []any{} },
		"scale must be":         func(_, s map[string]any) { lane(s, 1)["scale"] = "both" },
		"no valid source":       func(_, s map[string]any) { first(s)["source"] = "../x" },
		"color, slot or shift":  func(_, s map[string]any) { first(s)["color"] = 9 },
		"two series":            func(_, s map[string]any) { s["pair"] = map[string]any{"a": "s1", "b": "gone", "lag": 0} },
		"compare needs a start": func(_, s map[string]any) { s["compare"] = map[string]any{"label": "x"} },
		"a note needs":          func(_, s map[string]any) { s["notes"].([]any)[0].(map[string]any)["text"] = "" },
		"wrong type":            func(_, s map[string]any) { s["lanes"] = "none" },
	} {
		fx.refused(422, msg, "POST", "/v1/boards", observerTok, boardBody(change))
	}
}
