package assistant

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func TestFillCite(t *testing.T) {
	in := map[string]any{"volcano": "v 1", "catalogue": "", "type": []any{"VTA", "LF"}, "id": "e/1", "n": json.Number("3")}
	item := map[string]any{"id": "it1", "sid": "FDSN:XX_ST01__H_H_Z"}
	cases := []struct {
		tmpl string
		want string
		ok   bool
	}{
		{"/picker/events?volcano={volcano}&catalogue={catalogue}&type={type}", "/picker/events?volcano=v+1&type=VTA%2CLF", true},
		{"/picker/events/{id}", "/picker/events/e%2F1", true},
		{"/alarms/a/{missing}", "", false},
		{"/stream-health?sid={@sid}", "/stream-health?sid=FDSN%3AXX_ST01__H_H_Z", true},
		{"/picker/events/{@id}?n={n}", "/picker/events/it1?n=3", true},
		{"/services", "/services", true},
		{"/x?a={missing}", "/x", true},
		{"", "", false},
	}
	for _, c := range cases {
		got, ok := fillCite(c.tmpl, in, item)
		if got != c.want || ok != c.ok {
			t.Errorf("%s: %q %v, want %q %v", c.tmpl, got, ok, c.want, c.ok)
		}
	}
}

func TestCiteBook(t *testing.T) {
	var b citeBook
	h1 := b.add("one", "/a")
	h2 := b.add("two", "/b")
	if again := b.add("one again", "/a"); h1 != "c1" || h2 != "c2" || again != "c1" {
		t.Fatalf("%s %s %s", h1, h2, again)
	}
	used, unknown := b.used("As [c2] and [c1, c2] show; not [c7] nor [see c1] nor c2.")
	if len(used) != 2 || used[0].Handle != "c1" || used[1].Href != "/b" || unknown != 1 {
		t.Errorf("%+v %d", used, unknown)
	}
	if used, _ := b.used("no citations"); used == nil || len(used) != 0 {
		t.Errorf("%#v", used)
	}
}

// A turn's results carry handles: the whole result and each listed item, bound to their console routes.
func TestCitationsResolveToConsoleRoutes(t *testing.T) {
	d := newDownstream(t, map[string]http.HandlerFunc{
		"events_list_events": recorded(t, "events_list_events"),
		"alarms_get_summary": recorded(t, "alarms_get_summary"),
	})
	tt := session(t, d, strictPolicy())
	run(t, tt, "events_list_events", `{"volcano":"v1","type":"VTA"}`)
	res := run(t, tt, "alarms_get_summary", `{}`)
	if c := decoded(t, res.Content)["result"].(map[string]any)["cite"]; c != "c27" {
		t.Errorf("the summary's handle is %v, want c27 after the list and its 25 items", c)
	}
	_, cites := tt.finish("143 events [c1]; the first was ev00 [c2] and alarms are standing [c27]. [c99]")
	want := []Citation{
		{"c1", "Events of a volcano in a window, newest first (volcano v1, type VTA)", "/picker/events?volcano=v1&type=VTA"},
		{"c2", "ev00 · VTA · 2026-12-18T00:00:00Z", "/picker/events/ev00"},
		{"c27", strings.TrimSuffix(mustCatalogue(t).Tools[slices.IndexFunc(mustCatalogue(t).Tools, func(x Tool) bool { return x.Name == "alarms_get_summary" })].Description, "."), "/alarms"},
	}
	if !slices.Equal(cites, want) {
		t.Errorf("citations\n%+v\nwant\n%+v", cites, want)
	}
}

// Every cite and item_cite template of the catalogue builds a console route from its own parameters.
func TestCatalogueCitesBuild(t *testing.T) {
	for _, tool := range mustCatalogue(t).Tools {
		var schema struct{ Required []string }
		_ = json.Unmarshal(tool.InputSchema, &schema)
		in := map[string]any{}
		for _, p := range append(tool.PathParams, schema.Required...) {
			in[p] = "p1"
		}
		href, ok := fillCite(tool.Cite, in, nil)
		if !ok || !strings.HasPrefix(href, "/") || strings.Contains(href, "{") {
			t.Errorf("%s: cite %q gives %q", tool.Name, tool.Cite, href)
		}
		if tool.ItemCite != "" {
			item := map[string]any{"id": "i1", "code": "i1", "sid": "i1", "station_id": "i1"}
			if href, ok := fillCite(tool.ItemCite, nil, item); !ok || strings.Contains(href, "{") {
				t.Errorf("%s: item_cite %q gives %q", tool.Name, tool.ItemCite, href)
			}
		}
	}
}
