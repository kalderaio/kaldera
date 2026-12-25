package events

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func (e *env) catalogue(b []byte) Catalogue {
	var c Catalogue
	if err := json.Unmarshal(b, &c); err != nil {
		e.t.Fatalf("%v: %s", err, b)
	}
	return c
}

func (e *env) ids(path, token string) []string {
	e.t.Helper()
	code, _, b := e.do("GET", path, token, nil)
	if code != 200 {
		e.t.Fatalf("GET %s: %d %s", path, code, b)
	}
	var out struct {
		Events     []Event     `json:"events"`
		Catalogues []Catalogue `json:"catalogues"`
	}
	json.Unmarshal(b, &out)
	var ids []string
	for _, ev := range out.Events {
		ids = append(ids, ev.ID)
	}
	for _, c := range out.Catalogues {
		ids = append(ids, c.ID)
	}
	return ids
}

// research creates a members-only research catalogue owned by the analyst, with pia picking and rey reviewing.
func (e *env) research(id string, extra map[string]any) Catalogue {
	e.t.Helper()
	body := map[string]any{"id": id, "display_name": "Swarm study", "kind": "research", "volcanoes": []string{"volcano1"},
		"members": []map[string]string{{"kind": "user", "id": "pia", "role": "analyst"}, {"kind": "user", "id": "rey", "role": "reviewer"}}}
	for k, v := range extra {
		body[k] = v
	}
	code, _, b := e.do("POST", "/v1/catalogues", analyst, body)
	if code != 201 {
		e.t.Fatalf("create catalogue %d %s", code, b)
	}
	return e.catalogue(b)
}

// owns reports whether the catalogue lists the user as an owner.
func owns(c Catalogue, user string) bool {
	for _, m := range c.Members {
		if m.Kind == "user" && m.ID == user && m.Role == "owner" {
			return true
		}
	}
	return false
}

func inCat(cat, at, typ string) map[string]any {
	m := input(at, typ)
	if cat != "" {
		m["catalogue"] = cat
	}
	return m
}

func TestCatalogues(t *testing.T) {
	e := setup(t)

	code, _, b := e.do("GET", "/v1/catalogues/main", viewer, nil)
	m := e.catalogue(b)
	if code != 200 || m.Kind != "official" || m.Visibility != "members" || strings.Join(m.Volcanoes, ",") != "volcano1" ||
		m.Name != "//events.openkaldera.org/catalogues/main" || m.DisplayName != "Main" {
		t.Fatalf("main %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues", viewer, map[string]any{"display_name": "x", "kind": "research"}); code != 403 {
		t.Fatalf("a station reader cannot create a catalogue: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues", analyst, map[string]any{"display_name": "x", "kind": "official"}); code != 400 {
		t.Fatalf("only main is official: %d", code)
	}
	c := e.research("swarm", nil)
	if !owns(c, "ana") || c.CreatedBy != "ana" || c.Visibility != "members" || len(c.Members) != 3 ||
		c.Name != "//events.openkaldera.org/catalogues/swarm" {
		t.Fatalf("created %+v", c)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues", analyst, map[string]any{"id": "swarm", "display_name": "again", "kind": "research"}); code != 409 {
		t.Fatalf("a duplicate id: %d", code)
	}
	if c := e.research("self-named", map[string]any{"members": []map[string]string{{"kind": "user", "id": "ana", "role": "owner"}}}); !owns(c, "ana") || len(c.Members) != 1 {
		t.Fatalf("the creator named among the owners: %+v", c)
	}
	code, _, b = e.do("POST", "/v1/catalogues", seismo, map[string]any{"display_name": "Interns 2026", "kind": "training", "visibility": "platform"})
	tr := e.catalogue(b)
	if code != 201 || !strings.HasPrefix(tr.ID, "c-") || strings.Join(tr.Volcanoes, ",") != "volcano1" {
		t.Fatalf("a generated id, every volcano: %d %s", code, b)
	}

	// Who sees what.
	if got := strings.Join(e.ids("/v1/catalogues", viewer), ","); got != "main,"+tr.ID {
		t.Fatalf("a reader of main sees main and the platform-visible one: %s", got)
	}
	if got := strings.Join(e.ids("/v1/catalogues", pickerT), ","); got != tr.ID+",swarm" {
		t.Fatalf("a member with no role in main sees hers and the platform-visible one: %s", got)
	}
	if code, _, _ := e.do("GET", "/v1/catalogues/swarm", viewer, nil); code != 404 {
		t.Fatalf("a members-only catalogue is not found for others: %d", code)
	}

	// Managing: the owner and administrators.
	upd := map[string]any{"display_name": "Swarm study 2026", "kind": "research", "volcanoes": []string{"volcano1"},
		"settings": map[string]any{"automatic": []string{"measure"}}}
	if code, _, _ := e.do("PUT", "/v1/catalogues/swarm", reviewerT, upd); code != 403 {
		t.Fatalf("a reviewer does not manage: %d", code)
	}
	code, _, b = e.do("PUT", "/v1/catalogues/swarm", analyst, upd)
	if c = e.catalogue(b); code != 200 || c.DisplayName != "Swarm study 2026" || len(c.Members) != 3 || c.Settings.Automatic[0] != "measure" {
		t.Fatalf("update keeps members: %d %s", code, b)
	}
	if code, _, b := e.do("PUT", "/v1/catalogues/swarm", analyst, map[string]any{"display_name": "x", "kind": "research",
		"settings": map[string]any{"automatic": []string{"detect"}}}); code != 400 {
		t.Fatalf("an unknown automatic task: %d %s", code, b)
	}
	code, _, b = e.do("PUT", "/v1/catalogues/swarm/members", analyst, map[string]any{"members": []map[string]string{
		{"kind": "user", "id": "ana", "role": "owner"}, {"kind": "user", "id": "pia", "role": "analyst"},
		{"kind": "group", "id": "volcanologists", "role": "reviewer"}}})
	if c = e.catalogue(b); code != 200 || len(c.Members) != 3 || c.Members[0].Kind != "group" {
		t.Fatalf("members %d %s", code, b)
	}
	for _, bad := range [][]map[string]string{
		{{"kind": "team", "id": "x", "role": "analyst"}, {"kind": "user", "id": "ana", "role": "owner"}},
		{{"kind": "user", "id": "x", "role": "picker"}, {"kind": "user", "id": "ana", "role": "owner"}},
		{{"kind": "user", "id": "x:y", "role": "viewer"}, {"kind": "user", "id": "ana", "role": "owner"}},
		{{"kind": "user", "id": "pia", "role": "analyst"}},
	} {
		if code, _, b := e.do("PUT", "/v1/catalogues/swarm/members", analyst, map[string]any{"members": bad}); code != 400 {
			t.Fatalf("bad members %v: %d %s", bad, code, b)
		}
	}
	if code, _, _ := e.do("GET", "/v1/catalogues/swarm", reviewerT, nil); code != 404 {
		t.Fatalf("a removed member no longer sees it: %d", code)
	}
	group := userToken(t, "gus")
	if code, _, _ := e.do("PUT", "/v1/catalogues/swarm/members", group, map[string]any{"members": []any{}}); code != 403 {
		t.Fatalf("a group reviewer does not manage: %d", code)
	}

	// Members are shown to members and administrators only.
	if code, _, _ := e.do("PUT", "/v1/catalogues/"+tr.ID+"/members", seismo, map[string]any{"members": []map[string]string{
		{"kind": "user", "id": "sei", "role": "owner"}, {"kind": "user", "id": "pia", "role": "viewer"},
		{"kind": "group", "id": "interns", "role": "analyst"}}}); code != 200 {
		t.Fatalf("members of the training catalogue: %d", code)
	}
	for _, x := range []struct {
		token string
		want  int
	}{{viewer, 0}, {readerT, 0}, {pickerT, 3}, {userToken(t, "ivy"), 3}, {seismo, 3}, {adminT, 3}} {
		code, _, b := e.do("GET", "/v1/catalogues/"+tr.ID, x.token, nil)
		if c := e.catalogue(b); code != 200 || len(c.Members) != x.want || x.want > 0 && !owns(c, "sei") {
			t.Fatalf("%s sees %d members (want %d): %d %s", x.token, len(c.Members), x.want, code, b)
		}
	}
	code, _, b = e.do("GET", "/v1/catalogues", viewer, nil)
	if strings.Contains(string(b), `"interns"`) {
		t.Fatalf("the list hides members from a platform reader: %s", b)
	}

	// Main: only an administrator changes its description; its name, kind and visibility stay.
	mainUpd := map[string]any{"display_name": "Main", "kind": "official", "visibility": "members", "description": "The record"}
	if code, _, _ := e.do("PUT", "/v1/catalogues/main", seismo, mainUpd); code != 403 {
		t.Fatalf("a reviewer does not manage main: %d", code)
	}
	if code, _, b := e.do("PUT", "/v1/catalogues/main", adminT, mainUpd); code != 200 || e.catalogue(b).Description != "The record" {
		t.Fatalf("main's description: %d %s", code, b)
	}
	mainUpd["display_name"] = "Official"
	if code, _, _ := e.do("PUT", "/v1/catalogues/main", adminT, mainUpd); code != 400 {
		t.Fatalf("main cannot be renamed: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/main/archive", adminT, nil); code != 400 {
		t.Fatalf("main cannot be archived: %d", code)
	}
	// Main's members are its grants; the platform owns it.
	if code, _, _ := e.do("PUT", "/v1/catalogues/main/members", seismo, map[string]any{"members": []any{}}); code != 403 {
		t.Fatalf("a reviewer does not change main's members: %d", code)
	}
	code, _, b = e.do("PUT", "/v1/catalogues/main/members", adminT, map[string]any{"members": []map[string]string{
		{"kind": "user", "id": "ana", "role": "analyst"}, {"kind": "user", "id": "sei", "role": "reviewer"},
		{"kind": "user", "id": "vic", "role": "viewer"}, {"kind": "user", "id": "red", "role": "viewer"},
		{"kind": "user", "id": "pia", "role": "viewer"}}})
	if code != 200 || len(e.catalogue(b).Members) != 5 {
		t.Fatalf("main's members: %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/v1/catalogues/main", pickerT, nil); code != 200 {
		t.Fatalf("a new viewer of main reads it: %d", code)
	}

	// Archiving stops changes; restoring allows them again.
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/archive", pickerT, nil); code != 403 {
		t.Fatalf("a picker cannot archive: %d", code)
	}
	if code, _, b := e.do("POST", "/v1/catalogues/swarm/archive", analyst, nil); code != 200 || e.catalogue(b).ArchivedAt == nil {
		t.Fatalf("archive %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/events", pickerT, inCat("swarm", "2026-11-28T01:00:00Z", "VTA")); code != 403 {
		t.Fatalf("no picking in an archived catalogue: %d", code)
	}
	if got := e.ids("/v1/catalogues", pickerT); strings.Contains(strings.Join(got, ","), "swarm") {
		t.Fatalf("archived catalogues are listed only when asked: %v", got)
	}
	if got := e.ids("/v1/catalogues?archived=true", pickerT); !strings.Contains(strings.Join(got, ","), "swarm") {
		t.Fatalf("archived=true lists it: %v", got)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/restore", analyst, nil); code != 200 {
		t.Fatalf("restore %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/events", pickerT, inCat("swarm", "2026-11-28T01:00:00Z", "VTA")); code != 201 {
		t.Fatalf("picking again after restore: %d", code)
	}
}

func TestCatalogueEvents(t *testing.T) {
	e := setup(t)
	e.research("swarm", nil)

	// Old clients: no catalogue anywhere means main.
	code, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	official := e.event(b)
	if code != 201 || official.Catalogue != "main" || official.DerivedFrom != nil {
		t.Fatalf("an old client's event is main's: %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/events", pickerT, input("2026-11-28T01:00:00Z", "VTA")); code != 403 {
		t.Fatalf("a research picker cannot pick in main: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/events", seismo, inCat("swarm", "2026-11-28T01:00:00Z", "VTA")); code != 404 {
		t.Fatalf("an outsider, whatever the scopes, does not see the catalogue: %d", code)
	}
	code, _, b = e.do("POST", "/v1/events", pickerT, inCat("swarm", "2026-11-28T01:00:05Z", "VTB"))
	mine := e.event(b)
	if code != 201 || mine.Catalogue != "swarm" || mine.Author != "pia" {
		t.Fatalf("a picker picks in her catalogue: %d %s", code, b)
	}
	code, _, b = e.do("POST", "/v1/events", reviewerT, inCat("swarm", "2026-11-28T02:00:00Z", "MP"))
	theirs := e.event(b)
	if code != 201 {
		t.Fatalf("%d %s", code, b)
	}

	// Lists and reads are per catalogue; main is unchanged for old clients.
	if got := e.ids("/v1/events?start=2026-11-27T00:00:00Z&end=2026-11-29T00:00:00Z", viewer); len(got) != 1 || got[0] != official.ID {
		t.Fatalf("main's list: %v", got)
	}
	if got := e.ids("/v1/events?catalogue=swarm&start=2026-11-27T00:00:00Z&end=2026-11-29T00:00:00Z", pickerT); len(got) != 2 {
		t.Fatalf("the catalogue's list: %v", got)
	}
	if code, _, _ := e.do("GET", "/v1/events?catalogue=swarm", viewer, nil); code != 404 {
		t.Fatalf("not a member: %d", code)
	}
	if code, _, _ := e.do("GET", "/v1/events/"+mine.ID, viewer, nil); code != 404 {
		t.Fatalf("another catalogue's event is not found: %d", code)
	}
	if code, _, _ := e.do("GET", "/v1/events/"+official.ID, pickerT, nil); code != 403 {
		t.Fatalf("main needs a role in main: %d", code)
	}
	if code, _, b := e.do("GET", "/v1/events/"+official.ID, readerT, nil); code != 200 ||
		e.event(b).Name != "//events.openkaldera.org/catalogues/main/events/"+official.ID {
		t.Fatalf("a viewer of main reads it: %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/v1/event-types", userToken(t, "nobody"), nil); code != 200 {
		t.Fatalf("anyone signed in reads the vocabulary: %d", code)
	}
	if code, _, _ := e.do("GET", "/v1/event-types", "not-a-token-0000000", nil); code != 401 {
		t.Fatalf("an unknown token does not: %d", code)
	}
	for _, p := range []string{"/v1/seismicity", "/v1/seismicity/statistics", "/v1/hypocenters", "/v1/events/quakeml"} {
		if code, _, b := e.do("GET", p+"?catalogue=swarm&start=2026-11-27T00:00:00Z&end=2026-11-29T00:00:00Z", pickerT, nil); code != 200 {
			t.Fatalf("%s for a member: %d %s", p, code, b)
		}
		if code, _, _ := e.do("GET", p+"?catalogue=swarm", viewer, nil); code != 404 {
			t.Fatalf("%s for an outsider: %d", p, code)
		}
	}
	_, _, b = e.do("GET", "/v1/seismicity?catalogue=swarm&start=2026-11-27T00:00:00Z&end=2026-11-29T00:00:00Z", pickerT, nil)
	var s Seismicity
	json.Unmarshal(b, &s)
	_, _, b = e.do("GET", "/v1/seismicity?start=2026-11-27T00:00:00Z&end=2026-11-29T00:00:00Z", viewer, nil)
	var sm Seismicity
	json.Unmarshal(b, &sm)
	if s.Counts["VTB"] == nil || s.Counts["VTA"] != nil || sm.Counts["VTA"] == nil || sm.Counts["VTB"] != nil {
		t.Fatalf("seismicity per catalogue: %+v / %+v", s.Counts, sm.Counts)
	}

	// Pickers change their own events; reviewers any, and only they review.
	if code, _, _ := e.do("PUT", "/v1/events/"+theirs.ID, pickerT, inCat("", "2026-11-28T02:00:00Z", "LF"), "If-Match", `"1"`); code != 403 {
		t.Fatalf("a picker cannot edit another's event: %d", code)
	}
	if code, _, _ := e.do("PUT", "/v1/events/"+mine.ID, pickerT, inCat("main", "2026-11-28T01:00:05Z", "LF"), "If-Match", `"1"`); code != 400 {
		t.Fatalf("an event never moves: %d", code)
	}
	if code, _, b := e.do("PUT", "/v1/events/"+mine.ID, pickerT, inCat("", "2026-11-28T01:00:05Z", "LF"), "If-Match", `"1"`); code != 200 {
		t.Fatalf("a picker edits her own: %d %s", code, b)
	}
	rev := inCat("", "2026-11-28T01:00:05Z", "LF")
	rev["evaluation_status"] = "final"
	if code, _, _ := e.do("PUT", "/v1/events/"+mine.ID, pickerT, rev, "If-Match", `"2"`); code != 403 {
		t.Fatalf("a picker cannot finalise: %d", code)
	}
	if code, _, b := e.do("PUT", "/v1/events/"+mine.ID, reviewerT, rev, "If-Match", `"2"`); code != 200 {
		t.Fatalf("a reviewer finalises: %d %s", code, b)
	}
	if code, _, _ := e.do("DELETE", "/v1/events/"+theirs.ID, pickerT, nil, "If-Match", `"1"`); code != 403 {
		t.Fatalf("a picker cannot delete another's: %d", code)
	}
	if code, _, _ := e.do("DELETE", "/v1/events/"+theirs.ID, reviewerT, nil, "If-Match", `"1"`); code != 200 {
		t.Fatalf("a reviewer deletes: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/events/"+theirs.ID+"/restore", pickerT, nil); code != 403 {
		t.Fatalf("a picker cannot restore: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/events/"+theirs.ID+"/restore", reviewerT, nil); code != 200 {
		t.Fatalf("a reviewer restores: %d", code)
	}
	// A group's role counts like a user's.
	if code, _, b := e.do("PUT", "/v1/catalogues/swarm/members", analyst, map[string]any{"members": []map[string]string{
		{"kind": "user", "id": "ana", "role": "owner"}, {"kind": "user", "id": "pia", "role": "analyst"},
		{"kind": "group", "id": "seniors", "role": "reviewer"}}}); code != 200 {
		t.Fatalf("members %d %s", code, b)
	}
	senior := userToken(t, "sid")
	if code, _, b := e.do("PUT", "/v1/events/"+theirs.ID, senior, inCat("", "2026-11-28T02:00:00Z", "LF"), "If-Match", `"3"`); code != 200 {
		t.Fatalf("a group reviewer edits any event: %d %s", code, b)
	}

	// Revisions carry the catalogue.
	_, _, b = e.do("GET", "/v1/events/"+mine.ID+"/revisions", pickerT, nil)
	var revs struct{ Revisions []Revision }
	json.Unmarshal(b, &revs)
	for _, r := range revs.Revisions {
		if !strings.Contains(string(r.Document), `"catalogue": "swarm"`) && !strings.Contains(string(r.Document), `"catalogue":"swarm"`) {
			t.Fatalf("revision without its catalogue: %s", r.Document)
		}
	}
	if code, _, _ := e.do("GET", "/v1/events/"+mine.ID+"/revisions", viewer, nil); code != 404 {
		t.Fatalf("an outsider's revisions: %d", code)
	}
}

func TestCatalogueAutomatic(t *testing.T) {
	e := setup(t)
	e.research("swarm", nil)
	e.research("auto", map[string]any{"settings": map[string]any{"automatic": []string{"measure"}}})
	meas := func(id string) int {
		code, _, _ := e.do("PUT", "/v1/events/"+id+"/measurements", magApp, map[string]any{"based_on_version": 1, "amplitudes": []any{}})
		return code
	}
	_, _, b := e.do("POST", "/v1/events", pickerT, inCat("swarm", "2026-11-28T01:00:00Z", "VTA"))
	off := e.event(b)
	_, _, b = e.do("POST", "/v1/events", pickerT, inCat("auto", "2026-11-28T01:00:00Z", "VTA"))
	on := e.event(b)
	_, _, b = e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	official := e.event(b)
	if meas(off.ID) != 404 || meas(on.ID) != 200 || meas(official.ID) != 200 {
		t.Fatalf("the magnitude app measures main and catalogues that turn it on: %d %d %d", meas(off.ID), meas(on.ID), meas(official.ID))
	}
	if code, _, _ := e.do("PUT", "/v1/events/"+on.ID+"/classification", "classifier-0000000", map[string]any{"based_on_version": 1,
		"suggested_type": "VTA", "confidence": 0.5, "method": "rules"}); code != 404 {
		t.Fatalf("the classifier is not turned on there: %d", code)
	}
	if got := e.ids("/v1/catalogues", magApp); strings.Join(got, ",") != "main,auto" {
		t.Fatalf("an application lists main and the catalogues it works on: %v", got)
	}
	code, _, b := e.do("GET", "/v1/catalogues/auto", magApp, nil)
	if c := e.catalogue(b); code != 200 || len(c.Members) != 0 {
		t.Fatalf("an application does not see the members: %d %s", code, b)
	}
}

func TestCatalogueStream(t *testing.T) {
	e := setup(t)
	e.research("swarm", nil)
	e.research("open", map[string]any{"visibility": "platform"})
	follow := func(token, query string) (chan Event, int) {
		req, _ := http.NewRequest("GET", e.srv.URL+"/v1/events/stream?"+query, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		if resp.StatusCode != 200 {
			resp.Body.Close()
			return nil, resp.StatusCode
		}
		ch := make(chan Event, 16)
		go func() {
			defer resp.Body.Close()
			sc := bufio.NewScanner(resp.Body)
			sc.Buffer(make([]byte, 1<<20), 1<<20)
			for sc.Scan() {
				if d, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
					var ev Event
					json.Unmarshal([]byte(d), &ev)
					ch <- ev
				}
			}
		}()
		return ch, 200
	}
	if _, code := follow(viewer, "catalogue=swarm"); code != 404 {
		t.Fatalf("an outsider cannot follow a members-only catalogue: %d", code)
	}
	if _, code := follow(pickerT, ""); code != 403 {
		t.Fatalf("main's stream needs a role in main: %d", code)
	}
	oldClient, _ := follow(viewer, "volcano=volcano1")
	everything, _ := follow(viewer, "catalogue=*")
	member, _ := follow(pickerT, "catalogue=swarm")
	memberAll, _ := follow(pickerT, "catalogue=*")
	time.Sleep(300 * time.Millisecond)

	for _, x := range []struct{ token, cat string }{{pickerT, "swarm"}, {pickerT, "open"}, {analyst, ""}} {
		if code, _, b := e.do("POST", "/v1/events", x.token, inCat(x.cat, "2026-11-28T01:00:00Z", "VTA")); code != 201 {
			t.Fatalf("%d %s", code, b)
		}
	}
	got := func(ch chan Event, n int) string {
		var cats []string
		deadline := time.After(3 * time.Second)
		for len(cats) < n {
			select {
			case ev := <-ch:
				cats = append(cats, ev.Catalogue)
			case <-deadline:
				return strings.Join(cats, ",") + ",timeout"
			}
		}
		select { // nothing more arrives
		case ev := <-ch:
			cats = append(cats, ev.Catalogue)
		case <-time.After(500 * time.Millisecond):
		}
		return strings.Join(cats, ",")
	}
	if s := got(oldClient, 1); s != "main" {
		t.Fatalf("an old client follows main only: %s", s)
	}
	if s := got(everything, 2); s != "open,main" {
		t.Fatalf("catalogue=* for a reader of main: main and the platform-visible one, never members-only: %s", s)
	}
	if s := got(member, 1); s != "swarm" {
		t.Fatalf("a member follows her catalogue: %s", s)
	}
	if s := got(memberAll, 2); s != "swarm,open" {
		t.Fatalf("catalogue=* for a member with no role in main: her catalogues, not main: %s", s)
	}
}

func TestCopyProposeCompare(t *testing.T) {
	e := setup(t)
	e.research("swarm", nil)
	ctx := context.Background()

	var src []Event
	for i, typ := range []string{"VTA", "VTB", "VTA"} {
		code, _, b := e.do("POST", "/v1/events", analyst, input(fmt.Sprintf("2026-11-20T0%d:00:00Z", i+1), typ))
		if code != 201 {
			t.Fatalf("%d %s", code, b)
		}
		src = append(src, e.event(b))
	}
	mag := 1.7
	if code, _, b := e.do("PUT", "/v1/events/"+src[0].ID+"/measurements", magApp, map[string]any{"based_on_version": 1,
		"magnitudes": []MagnitudeEntry{{Type: "ML", Value: mag, Method: "m"}}, "amplitudes": []any{}}); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, b := e.do("PUT", "/v1/events/"+src[0].ID+"/origin", "locator-0000000000", map[string]any{"based_on_version": 1,
		"origin": map[string]any{"method": "homogeneous-v1", "time": "2026-11-20T00:59:59.5Z", "latitude": -7.54, "longitude": 100.44,
			"depth_km": 2.1}, "arrivals": []map[string]any{{"sid": "FDSN:XX_STN01_00_H_H_Z", "phase": "P", "residual_s": 0.1,
			"distance_km": 1.2, "azimuth_deg": 30}}}); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := e.do("PUT", "/v1/events/"+src[2].ID, seismo, map[string]any{"volcano": "volcano1", "time": "2026-11-20T03:00:00Z",
		"duration_s": 20, "type": "VTA", "evaluation_status": "rejected", "picks": []any{}}, "If-Match", `"1"`); code != 200 {
		t.Fatal("reject")
	}

	// Copy by ids: provenance, a fresh preliminary event of the caller, the source untouched.
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/copy", viewer, map[string]any{"events": []string{src[0].ID}}); code != 404 {
		t.Fatalf("an outsider cannot copy in: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/main/copy", seismo, map[string]any{"events": []string{src[0].ID}}); code != 400 {
		t.Fatalf("copying into main: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/copy", pickerT, map[string]any{"events": []string{src[0].ID}}); code != 403 {
		t.Fatalf("copying needs reading the source: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/copy", analyst, map[string]any{"events": []string{src[0].ID},
		"from_catalogue": "main", "filter": map[string]any{}}); code != 400 {
		t.Fatalf("both ids and a filter: %d", code)
	}
	many := make([]string, maxCopy+1)
	for i := range many {
		many[i] = src[0].ID
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/copy", analyst, map[string]any{"events": many}); code != 400 {
		t.Fatalf("more than the limit: %d", code)
	}
	// The analyst owns the catalogue and reads main.
	code, _, b := e.do("POST", "/v1/catalogues/swarm/copy", analyst, map[string]any{"events": []string{src[0].ID}})
	var created struct{ Created []string }
	json.Unmarshal(b, &created)
	if code != 201 || len(created.Created) != 1 || created.Created[0] == src[0].ID {
		t.Fatalf("copy %d %s", code, b)
	}
	_, _, b = e.do("GET", "/v1/events/"+created.Created[0], pickerT, nil)
	cp := e.event(b)
	_, _, b = e.do("GET", "/v1/events/"+src[0].ID, analyst, nil)
	orig := e.event(b)
	if cp.Catalogue != "swarm" || cp.DerivedFrom == nil || *cp.DerivedFrom != (DerivedFrom{Catalogue: "main", Event: orig.ID, Version: orig.Version}) ||
		cp.EvaluationStatus != "preliminary" || cp.Author != "ana" || cp.Version != 1 || cp.Type != "VTA" || len(cp.Picks) != 1 ||
		cp.Magnitude == nil || *cp.Magnitude != 1.7 || cp.Origin == nil || cp.Origin.ID == orig.Origin.ID ||
		cp.Origin.Latitude != -7.54 || len(cp.Origin.Arrivals) != 1 {
		t.Fatalf("copy:\n%+v\nof\n%+v", cp, orig)
	}
	if orig.EvaluationStatus != "confirmed" || orig.Version != 1 {
		t.Fatalf("the source changed: %+v", orig)
	}

	// Copy a range: VTA events of the period, rejected ones left out by default.
	code, _, b = e.do("POST", "/v1/catalogues/swarm/copy", analyst, map[string]any{"from_catalogue": "main",
		"filter": map[string]any{"types": []string{"VTA"}, "start": "2026-11-20T00:00:00Z", "end": "2026-11-21T00:00:00Z"}})
	created.Created = nil
	json.Unmarshal(b, &created)
	if code != 201 || len(created.Created) != 1 {
		t.Fatalf("copy a range: %d %s", code, b)
	}
	if code, _, _ := e.do("POST", "/v1/catalogues/swarm/copy", analyst, map[string]any{"from_catalogue": "main",
		"filter": map[string]any{"start": "2026-11-21T00:00:00Z", "end": "2026-11-20T00:00:00Z"}}); code != 400 {
		t.Fatalf("a backwards range: %d", code)
	}

	// Propose back: reviewers only; a preliminary manual event in main, once per version.
	if code, _, _ := e.do("POST", "/v1/events/"+cp.ID+"/propose", pickerT, nil); code != 403 {
		t.Fatalf("a picker cannot propose: %d", code)
	}
	if code, _, _ := e.do("POST", "/v1/events/"+orig.ID+"/propose", seismo, nil); code != 400 {
		t.Fatalf("main's event cannot be proposed to main: %d", code)
	}
	code, _, b = e.do("POST", "/v1/events/"+cp.ID+"/propose", reviewerT, map[string]string{"note": "better S picks"})
	prop := e.event(b)
	if code != 201 || prop.Catalogue != "main" || prop.EvaluationMode != "manual" || prop.EvaluationStatus != "preliminary" ||
		prop.Note != "proposed from swarm: better S picks" || prop.Author != "rey" || prop.DerivedFrom == nil ||
		*prop.DerivedFrom != (DerivedFrom{Catalogue: "swarm", Event: cp.ID, Version: 1}) || len(prop.Picks) != 1 {
		t.Fatalf("propose %d %s", code, b)
	}
	code, _, b = e.do("POST", "/v1/events/"+cp.ID+"/propose", reviewerT, nil)
	if code != 409 || !strings.Contains(string(b), prop.ID) {
		t.Fatalf("proposing the same version again: %d %s", code, b)
	}

	// Compare: the catalogue now has two copies of src[0]; main has src[0], src[1] and the proposal.
	code, _, b = e.do("GET", "/v1/catalogues/swarm/compare?with=main&start=2026-11-20T00:00:00Z&end=2026-11-21T00:00:00Z", pickerT, nil)
	if code != 403 {
		t.Fatalf("comparing needs reading both: %d %s", code, b)
	}
	code, _, b = e.do("GET", "/v1/catalogues/swarm/compare?start=2026-11-20T00:00:00Z&end=2026-11-21T00:00:00Z&tolerance_s=3", analyst, nil)
	var c Comparison
	json.Unmarshal(b, &c)
	if code != 200 || c.With != "main" || c.ToleranceS != 3 || c.Counts != (CompareCounts{Left: 2, Right: 3, Both: 2, OnlyLeft: 0, OnlyRight: 1}) ||
		c.Picks["P"].Count != 2 || c.Picks["P"].MedianAbsS != 0 || c.Types.Labels[0] != "VTA" || c.Types.Matrix[0][0] != 2 {
		t.Fatalf("compare %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/v1/catalogues/swarm/compare?tolerance_s=0", analyst, nil); code != 400 {
		t.Fatalf("a bad tolerance: %d", code)
	}

	// Only main's changes are published.
	old := OutboxDelay
	OutboxDelay = 0
	t.Cleanup(func() { OutboxDelay = old })
	sink := &memSink{}
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go e.store.RunOutbox(cctx, sink, "r", nil)
	var total int
	e.store.db.QueryRow(ctx, `SELECT count(*) FROM event_revisions r JOIN events e ON e.id = r.event_id WHERE e.catalogue = 'main'`).Scan(&total)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		var cur int64
		var last int64
		e.store.db.QueryRow(ctx, `SELECT coalesce((SELECT seq FROM outbox_cursor WHERE name = 'kafka'), 0)`).Scan(&cur)
		e.store.db.QueryRow(ctx, `SELECT max(seq) FROM event_revisions`).Scan(&last)
		if cur == last {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	sink.mu.Lock()
	defer sink.mu.Unlock()
	if len(sink.evs) != total {
		t.Fatalf("published %d, main has %d revisions", len(sink.evs), total)
	}
	for _, ev := range sink.evs {
		if revisionCatalogue(Revision{Document: ev.Data}) != Main || !strings.Contains(string(ev.Data), `"catalogue"`) {
			t.Fatalf("published another catalogue's change: %s", ev.Data)
		}
	}
}

// TestReconcile: start-up rewrites the relationships the catalogues and events decide, and removes the ones they no
// longer do; members are left as they are.
func TestReconcile(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	e.research("swarm", map[string]any{"settings": map[string]any{"automatic": []string{"locate"}}})
	code, _, b := e.do("POST", "/v1/events", pickerT, inCat("swarm", "2026-11-28T01:00:00Z", "VTA"))
	if code != 201 {
		t.Fatalf("%d %s", code, b)
	}
	ev := e.event(b)
	obj := "catalogue:swarm"
	stale := []authz.Tuple{{User: "user:*", Relation: "viewer", Object: obj}, {User: authz.Platform, Relation: "measure_enabled", Object: obj}}
	lost := []authz.Tuple{{User: authz.Platform, Relation: "locate_enabled", Object: obj},
		{User: obj, Relation: "parent", Object: "event:" + ev.ID}, {User: "user:pia", Relation: "author", Object: "event:" + ev.ID}}
	// Roles granted through IAM's bindings are the same tuples as members: the reconcile keeps them.
	viaIAM := []authz.Tuple{{User: "group:geo#member", Relation: "analyst", Object: obj}, {User: "user:ivy", Relation: "viewer", Object: obj}}
	if err := e.store.Authz.Write(ctx, append(stale, viaIAM...), lost); err != nil {
		t.Fatal(err)
	}
	e.store.Reconcile(ctx)
	has := func(tu authz.Tuple) bool {
		ok, err := e.store.Authz.CheckRelation(ctx, tu.User, tu.Relation, tu.Object)
		if err != nil {
			t.Fatal(err)
		}
		return ok
	}
	for _, tu := range lost {
		if !has(tu) {
			t.Errorf("not rewritten: %+v", tu)
		}
	}
	if has(authz.Tuple{User: "user:someone", Relation: "viewer", Object: obj}) || has(stale[1]) {
		t.Error("stale relationships kept")
	}
	for _, tu := range append(viaIAM, authz.Tuple{User: "user:rey", Relation: "reviewer", Object: obj}) {
		if !has(tu) {
			t.Errorf("a member lost: %+v", tu)
		}
	}
}
