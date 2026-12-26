package obslog

import (
	"strings"
	"testing"
	"time"
)

const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

func block(id, typ, text, fill string) map[string]any {
	return map[string]any{"id": id, "type": typ, "text": text, "fill": fill}
}

func weeklyTemplate() map[string]any {
	return map[string]any{"title": "Weekly", "language": "en", "kinds": []any{"weekly"}, "version": 0, "footer": "Footer",
		"letterhead": map[string]any{"lines": []any{"Sample Observatory"}},
		"blocks": []any{
			block("head", "heading", "Activity of {volcano}, {period}", ""),
			block("quakes", "text", "There were {quakes.total} earthquakes: {quakes.list}. This is {quakes.compare} the week before ({quakes.previous}).", "standard"),
			block("line", "text", "The line ran from {line.L1.min} m to {line.L1.max} m.", "standard"),
			block("danger", "text", "Stay 3 km away. Level {level}.", "confirm"),
			block("dome", "text", "ignored in a report", "write"),
			block("photo", "picture", "The summit", ""),
			map[string]any{"id": "chart", "type": "chart", "show": "quakes", "days": 90, "text": "Three months"},
		}}
}

func blocksOf(r map[string]any) map[string]map[string]any {
	out := map[string]map[string]any{}
	for _, b := range r["document"].(map[string]any)["blocks"].([]any) {
		m := b.(map[string]any)
		out[m["id"].(string)] = m
	}
	return out
}

func TestTemplateRules(t *testing.T) {
	fx := newFixture(t)
	path := "/v1/report-templates/testvolcano"
	fx.must(404, "GET", path, viewerTok, nil)
	fx.must(403, "PUT", path, analystTok, weeklyTemplate())
	for want, change := range map[string]func(m map[string]any){
		"kind of report": func(m map[string]any) { m["kinds"] = []any{} },
		"language":       func(m map[string]any) { m["language"] = "fr" },
		"id of its own": func(m map[string]any) {
			m["blocks"] = []any{block("a", "heading", "x", ""), block("a", "heading", "x", "")}
		},
		"fill must be": func(m map[string]any) { m["blocks"] = []any{block("a", "text", "x", "")} },
		"show must be": func(m map[string]any) {
			m["blocks"] = []any{map[string]any{"id": "a", "type": "chart", "show": "flows"}}
		},
	} {
		m := weeklyTemplate()
		change(m)
		fx.refused(400, want, "PUT", path, reviewerTok, m)
	}
	if v := fx.must(200, "PUT", path, reviewerTok, weeklyTemplate())["version"]; v != 1.0 {
		t.Errorf("version %v", v)
	}
	fx.refused(409, "changed since", "PUT", path, reviewerTok, weeklyTemplate())
	p := fx.must(200, "POST", path+"/preview", reviewerTok, weeklyTemplate())
	if v := p["document"].(map[string]any)["values"].(map[string]any); v["period"] != "28 November – 4 December 2026" {
		t.Errorf("the preview covers the last seven days: %v", v["period"])
	}
	if n := fx.must(200, "GET", "/v1/reports", viewerTok, nil)["total"]; n != 0.0 {
		t.Error("a preview was saved")
	}
	fx.must(204, "DELETE", path, reviewerTok, nil)
	fx.must(404, "GET", path, viewerTok, nil)
}

func TestReportFromTemplate(t *testing.T) {
	fx := newFixture(t)
	fx.src.levelAt = fx.clock.AddDate(0, -2, 0)
	fx.must(200, "PUT", "/v1/report-templates/testvolcano", reviewerTok, weeklyTemplate())
	if r := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "daily", "period_start": "2026-11-20"}); r["document"] != nil {
		t.Error("the template is for weekly reports only")
	}
	r := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "weekly", "period_start": "2026-11-20"})
	id := r["id"].(string)
	url := "/v1/reports/" + id
	d := r["document"].(map[string]any)
	v := d["values"].(map[string]any)
	for code, want := range map[string]string{"period": "20 – 26 November 2026", "level": "SIAGA", "quakes.total": "504", "quakes.previous": "504", "quakes.compare": "the same as",
		"quakes.list": "336 multiphase (MP) and 168 deep volcanic (VTA)", "quakes.TT": "0", "line.L1.min": "3,839.540", "line.L1.change": "−27", "rain.max": "21.0", "rain.gauge": "Gauge One", "rain.minutes": "120"} {
		if v[code] != want {
			t.Errorf("%s = %v, want %q", code, v[code], want)
		}
	}
	if _, ok := v["plume.max"]; ok {
		t.Error("nobody observed a plume, so it has no value")
	}
	if n := len(d["trend"].(map[string]any)["days"].([]any)); n != 90 {
		t.Errorf("%d days of trend", n)
	}
	b := blocksOf(r)
	if b["dome"]["text"] != "" || b["danger"]["text"] != "Stay 3 km away. Level {level}." {
		t.Errorf("starting texts: %v", b)
	}

	submit := func(msg string) { t.Helper(); fx.refused(409, msg, "POST", url+"/submit", analystTok, nil) }
	put := func(edits ...any) map[string]any {
		return fx.must(200, "PUT", url, analystTok, map[string]any{"document": map[string]any{"blocks": edits}})
	}
	submit("block 4 must be confirmed")
	put(map[string]any{"id": "danger", "text": "Stay 5 km away. Level {level}.", "confirmed": true}, map[string]any{"id": "dome", "confirmed": true})
	submit("block 5 is still empty")
	fx.refused(400, "not a paragraph to write", "PUT", url, analystTok, map[string]any{"texts": map[string]any{"danger": "Come closer."}})
	fx.must(200, "PUT", url, analystTok, map[string]any{"texts": map[string]any{"dome": "No change; plume {plume.max} m."}})
	submit("no value for {plume.max}")
	put(map[string]any{"id": "dome", "text": "No change."})
	submit("block 6 has no picture")
	fx.refused(400, "JPEG or PNG", "POST", "/v1/report-pictures", analystTok, map[string]any{"data": "aGVsbG8="})
	fx.refused(404, "not found", "PUT", url, analystTok, map[string]any{"document": map[string]any{"blocks": []any{map[string]any{"id": "photo", "picture": strings.Repeat("0", 64)}}}})
	pic := fx.must(201, "POST", "/v1/report-pictures", analystTok, map[string]any{"data": png})["id"].(string)
	fx.must(201, "POST", "/v1/report-pictures", analystTok, map[string]any{"data": png})
	if got := fx.must(200, "GET", "/v1/report-pictures/"+pic, viewerTok, nil); got["type"] != "image/png" || got["data"] != png {
		t.Errorf("picture: %v", got["type"])
	}
	put(map[string]any{"id": "photo", "picture": pic})

	fx.src.levelAt = fx.clock.AddDate(0, 1, 0)
	if fx.must(200, "POST", url+"/refresh", analystTok, nil); true {
		submit("no value for {level}")
	}
	fx.src.levelAt = fx.clock.AddDate(0, -2, 0)
	fx.must(200, "POST", url+"/refresh", analystTok, nil)
	submit("block 4 must be confirmed")
	put(map[string]any{"id": "danger", "confirmed": true})
	fx.must(200, "POST", url+"/submit", analystTok, nil)
	fx.must(200, "POST", url+"/sign", reviewerTok, nil)

	fx.must(200, "PUT", "/v1/settings", reviewerTok, map[string]any{"broadcast_groups": []any{"g1"}})
	fx.must(200, "POST", url+"/publish", reviewerTok, nil)
	mail := fx.bc.created[0]["content"].([]map[string]any)[1]["email_body"].(string)
	if !strings.Contains(mail, "There were 504 earthquakes") || !strings.Contains(mail, "Stay 5 km away. Level SIAGA.") || strings.Contains(mail, "NARRATIVE") {
		t.Errorf("email: %s", mail)
	}

	fx.clock = fx.clock.Add(time.Hour)
	next := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "weekly", "period_start": "2026-11-27"})
	b = blocksOf(next)
	if b["danger"]["text"] != "Stay 5 km away. Level {level}." || b["danger"]["confirmed"] != nil || b["dome"]["text"] != "" || b["photo"]["picture"] != nil {
		t.Errorf("the next report starts from the signed one's words, unconfirmed: %v", b)
	}
	fix := fx.must(201, "POST", url+"/correct", analystTok, map[string]any{"note": "Wrong picture"})
	if b = blocksOf(fix); b["dome"]["text"] != "No change." || b["photo"]["picture"] != pic || b["danger"]["confirmed"] != true {
		t.Errorf("a correction copies the document: %v", b)
	}
}

func TestPlacesAndWords(t *testing.T) {
	far, near := 2000.0, 1600.0
	places := placeTotals([]*Entry{{Activity: []Activity{{Kind: "avalanche", Direction: "SW", Place: "River A", Count: 2, RunoutM: &near}, {Kind: "avalanche", Direction: "S", Count: 1}}},
		{Activity: []Activity{{Kind: "avalanche", Direction: "S", Place: "river a", Count: 3, RunoutM: &far}, {Kind: "pyroclastic_flow", Direction: "S", Count: 1}}}})
	v := map[string]string{}
	observationValues(v, ObservationsSection{ByPlace: places}, "id")
	if v["avalanche.list"] != "5 ke arah River A sejauh maksimum 2.000 m dan 1 ke arah selatan" || v["pyroclastic_flow.count"] != "1" || v["rockfall.list"] != "tidak ada" {
		t.Errorf("%v", v)
	}
	if s := numberText(-1234567.891, 2, "id"); s != "−1.234.567,89" {
		t.Error(s)
	}
	if s := numberText(-0.001, 1, "en"); s != "0.0" {
		t.Error(s)
	}
	if s := rangeText(time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 5, 0, 0, 0, 0, time.UTC), "id"); s != "30 Desember 2026 – 5 Januari 2027" {
		t.Error(s)
	}
}

func TestReportIsEditedLikeADocument(t *testing.T) {
	fx := newFixture(t)
	fx.must(200, "PUT", "/v1/report-templates/testvolcano", reviewerTok, weeklyTemplate())
	r := fx.must(201, "POST", "/v1/reports", analystTok, map[string]any{"volcano": "testvolcano", "kind": "weekly", "period_start": "2026-11-20"})
	url := "/v1/reports/" + r["id"].(string)
	edit := func(doc map[string]any) map[string]any { return map[string]any{"document": doc} }
	order := func(r map[string]any) string {
		var ids []string
		for _, b := range r["document"].(map[string]any)["blocks"].([]any) {
			ids = append(ids, b.(map[string]any)["id"].(string))
		}
		return strings.Join(ids, " ")
	}
	r = fx.must(200, "PUT", url, analystTok, edit(map[string]any{
		"blocks": []any{map[string]any{"id": "note", "type": "text", "fill": "confirm", "text": "An extra note."}, map[string]any{"id": "pic2", "type": "picture", "width": 50}},
		"order":  []any{"head", "note", "danger", "quakes", "pic2"},
	}))
	if got := order(r); got != "head note danger dome photo chart quakes line pic2" {
		t.Errorf("order %s", got)
	}
	if b := blocksOf(r); b["note"]["added"] != true || b["note"]["fill"] != "standard" || b["pic2"]["width"] != 50.0 {
		t.Errorf("added blocks: %v %v", b["note"], b["pic2"])
	}
	rev := r["revision"].(float64)
	fx.refused(409, "changed since", "PUT", url, analystTok, map[string]any{"revision": rev - 1, "narrative": "x"})
	fx.refused(400, "comes from the template", "PUT", url, analystTok, edit(map[string]any{"removed": []any{"danger"}}))
	fx.refused(400, "has no block", "PUT", url, analystTok, edit(map[string]any{"blocks": []any{map[string]any{"id": "gone", "text": "x"}}}))
	fx.refused(400, "cannot be added", "PUT", url, analystTok, edit(map[string]any{"blocks": []any{map[string]any{"id": "l", "type": "letterhead"}}}))
	fx.refused(400, "10 to 100", "PUT", url, analystTok, edit(map[string]any{"blocks": []any{map[string]any{"id": "pic2", "width": 5}}}))
	r = fx.must(200, "PUT", url, analystTok, map[string]any{"revision": rev, "document": map[string]any{"removed": []any{"note", "pic2"}}})
	if got := order(r); got != "head danger dome photo chart quakes line" || r["revision"].(float64) != rev+1 {
		t.Errorf("after removing: %s, revision %v", got, r["revision"])
	}
}

func TestPlainText(t *testing.T) {
	for in, want := range map[string]string{
		"**Bold** and *it***alic** __under__":  "Bold and italic under",
		"{:center}Middle\n\n\\\n\n{:right}End": "Middle\n\n\n\nEnd",
		`5 \* 3 \_\_ a\\b`:                     `5 * 3 __ a\b`,
		"\\- not a list\n1\\. neither":         "- not a list\n1. neither",
		"3 * 4 ** 5":                           "3 * 4 ** 5",
	} {
		if got := plainText(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func TestAutomaticSavesMakeOneAuditEntry(t *testing.T) {
	var e editLog
	at := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	for _, x := range []struct {
		key  string
		in   time.Duration
		want bool
	}{{"r1 a", 0, true}, {"r1 a", 9 * time.Minute, false}, {"r1 b", 9 * time.Minute, true}, {"r1 a", 10 * time.Minute, true}} {
		if e.first(x.key, at.Add(x.in)) != x.want {
			t.Errorf("%s after %s: want %v", x.key, x.in, x.want)
		}
	}
}
