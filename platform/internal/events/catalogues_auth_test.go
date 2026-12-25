package events

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
)

// TestPermissionMatrix checks what each kind of principal may do in each kind of catalogue, through the
// relationships the catalogues write and the grants a member list makes, on the authorization model.
func TestPermissionMatrix(t *testing.T) {
	now := time.Now()
	main := Catalogue{ID: Main, Visibility: "members"}
	research := Catalogue{ID: "swarm-study", Visibility: "members"}
	public := research
	public.ID, public.Visibility = "open", "platform"
	auto := research
	auto.ID, auto.Settings.Automatic = "auto", []string{"measure", "classify"}
	archived := research
	archived.ID, archived.ArchivedAt = "old", &now
	cats := []Catalogue{main, research, public, auto, archived}

	tuples := []authz.Tuple{
		{User: "user:adm", Relation: "admin", Object: authz.Platform},
		{User: "user:ana", Relation: "analyst", Object: "catalogue:main"},
		{User: "user:sei", Relation: "reviewer", Object: "catalogue:main"},
		{User: "user:red", Relation: "viewer", Object: "catalogue:main"},
		{User: "user:sam", Relation: "viewer", Object: authz.Platform},
		{User: "service:magnitude", Relation: "measurer", Object: authz.Platform},
		{User: "service:locator", Relation: "locator", Object: authz.Platform},
		{User: "user:ivy", Relation: "member", Object: "group:interns"},
		{User: "user:sid", Relation: "member", Object: "group:interns"},
		{User: "user:sid", Relation: "member", Object: "group:seniors"},
	}
	members := []Member{{Kind: "user", ID: "olga", Role: "owner"}, {Kind: "user", ID: "vera", Role: "viewer"},
		{Kind: "user", ID: "pete", Role: "analyst"}, {Kind: "user", ID: "rita", Role: "reviewer"},
		{Kind: "group", ID: "interns", Role: "analyst"}, {Kind: "group", ID: "seniors", Role: "reviewer"}}
	for _, c := range cats {
		tuples = append(tuples, c.structural()...)
		tuples = append(tuples, eventTuples(c.ID, "e-"+c.ID, "service:detector")...)
		if c.ID != Main {
			for _, m := range members {
				tuples = append(tuples, m.tuple(c.ID))
			}
		}
	}
	a := &API{Store: &Store{Authz: authztest.New(t, tuples...)}}

	type act string
	const (
		read, pick, review, manage, measure, locate, classify act = "read", "pick", "review", "manage", "measure", "locate", "classify"
	)
	onCatalogue := map[act]string{read: permCatalogueGet, pick: permEventCreate, review: permCatalogueReview, manage: permCatalogueUpdate}
	onEvent := map[act]string{measure: permEventMeasure, locate: permEventLocate, classify: permEventClassify}
	all := []act{read, pick, review, manage, measure, locate, classify}
	cases := []struct {
		name      string
		principal string
		c         Catalogue
		want      []act
	}{
		{"main: no role", "user:nobody", main, nil},
		{"main: a platform viewer has no say", "user:sam", main, nil},
		{"main: viewer", "user:red", main, []act{read}},
		{"main: analyst", "user:ana", main, []act{read, pick}},
		{"main: reviewer", "user:sei", main, []act{read, pick, review}},
		{"main: admin", "user:adm", main, all},
		{"main: magnitude app", "service:magnitude", main, []act{read, measure}},
		{"main: locator app", "service:locator", main, []act{read, locate}},
		{"main: a research member has no say", "user:rita", main, nil},
		{"research: outsider with roles in main", "user:sei", research, nil},
		{"research: viewer", "user:vera", research, []act{read}},
		{"research: analyst", "user:pete", research, []act{read, pick}},
		{"research: reviewer", "user:rita", research, []act{read, pick, review}},
		{"research: owner", "user:olga", research, []act{read, pick, review, manage}},
		{"research: group analyst", "user:ivy", research, []act{read, pick}},
		{"research: highest of several groups", "user:sid", research, []act{read, pick, review}},
		{"research: a user named like a group is not its member", "user:interns", research, nil},
		{"research: admin", "user:adm", research, all},
		{"platform visibility: anyone signed in reads", "user:nobody", public, []act{read}},
		{"platform visibility: analysts of main only read", "user:ana", public, []act{read}},
		{"platform visibility: not applications", "service:magnitude", public, nil},
		{"automatic off: magnitude app", "service:magnitude", research, nil},
		{"automatic on: magnitude app", "service:magnitude", auto, []act{read, measure}},
		{"automatic on, not its task: locator", "service:locator", auto, nil},
		{"archived: analyst only reads", "user:pete", archived, []act{read}},
		{"archived: owner reads and manages", "user:olga", archived, []act{read, manage}},
		{"archived: no task runs", "service:magnitude", archived, nil},
	}
	ctx := context.Background()
	for _, c := range cases {
		tok := auth.Token{Principal: c.principal}
		c.c.Name = catalogueName(c.c.ID)
		for _, x := range all {
			name, perm, read := c.c.Name, onCatalogue[x], permCatalogueGet
			if p, ok := onEvent[x]; ok {
				name, perm, read = eventName(c.c.ID, "e-"+c.c.ID), p, permEventGet
			}
			r, err := a.can(ctx, tok, name, read, perm)
			if err != nil {
				t.Fatal(err)
			}
			got := a.decide(c.c, r, []string{perm}, name) == nil
			if want := slices.Contains(c.want, x); got != want {
				t.Errorf("%s: %s = %v, want %v", c.name, x, got, want)
			}
		}
	}
}

// TestEventEditors: in main analysts edit each other's events; elsewhere only their own, and reviewers any.
func TestEventEditors(t *testing.T) {
	research := Catalogue{ID: "swarm-study", Visibility: "members"}
	tuples := append(Catalogue{ID: Main}.structural(), research.structural()...)
	tuples = append(tuples,
		authz.Tuple{User: "user:ana", Relation: "analyst", Object: "catalogue:main"},
		authz.Tuple{User: "service:detector", Relation: "analyst", Object: "catalogue:main"},
		authz.Tuple{User: "user:pete", Relation: "analyst", Object: "catalogue:swarm-study"},
		authz.Tuple{User: "user:paula", Relation: "analyst", Object: "catalogue:swarm-study"},
		authz.Tuple{User: "user:rita", Relation: "reviewer", Object: "catalogue:swarm-study"})
	tuples = append(tuples, eventTuples(Main, "auto", "service:detector")...)
	tuples = append(tuples, eventTuples(Main, "anas", "user:ana")...)
	tuples = append(tuples, eventTuples("swarm-study", "petes", "user:pete")...)
	a := &API{Store: &Store{Authz: authztest.New(t, tuples...)}}
	for _, c := range []struct {
		principal, catalogue, event string
		edit, review                bool
	}{
		{"user:ana", Main, "auto", true, false},
		{"service:detector", Main, "anas", true, false},
		{"user:pete", "swarm-study", "petes", true, false},
		{"user:paula", "swarm-study", "petes", false, false},
		{"user:rita", "swarm-study", "petes", true, true},
		{"user:ana", "swarm-study", "petes", false, false},
	} {
		r, err := a.can(context.Background(), auth.Token{Principal: c.principal}, eventName(c.catalogue, c.event), permEventUpdate, permEventReview)
		if err != nil {
			t.Fatal(err)
		}
		if r[permEventUpdate] != c.edit || r[permEventReview] != c.review {
			t.Errorf("%s on %s: edit %v review %v, want %v %v", c.principal, c.event, r[permEventUpdate], r[permEventReview], c.edit, c.review)
		}
	}
}

// TestStatusRules: without reviewing rights, an editor changes only what is not reviewed or final, and rejects only
// automatic events.
func TestStatusRules(t *testing.T) {
	auto := &Event{EvaluationMode: "automatic", EvaluationStatus: "preliminary"}
	manual := &Event{EvaluationMode: "manual", EvaluationStatus: "confirmed"}
	final := &Event{EvaluationMode: "manual", EvaluationStatus: "final"}
	for _, c := range []struct {
		name         string
		review, edit bool
		cur          *Event
		status, mode string
		ok           bool
	}{
		{"create preliminary", false, true, nil, "preliminary", "manual", true},
		{"create final", false, true, nil, "final", "manual", false},
		{"create final as reviewer", true, true, nil, "final", "manual", true},
		{"edit another's", false, false, manual, "confirmed", "manual", false},
		{"edit own", false, true, manual, "confirmed", "manual", true},
		{"edit a final event", false, true, final, "final", "manual", false},
		{"reject automatic", false, true, auto, "rejected", "automatic", true},
		{"reject manual", false, true, manual, "rejected", "manual", false},
		{"reviewer rejects manual", true, false, manual, "rejected", "manual", true},
	} {
		err := statusAllowed(c.review, c.edit, c.cur, c.status, c.mode)
		if (err == nil) != c.ok || err != nil && !errors.Is(err, errForbidden) {
			t.Errorf("%s: %v", c.name, err)
		}
	}
}

func TestCompareMatching(t *testing.T) {
	t0 := time.Date(2026, 11, 20, 3, 0, 0, 0, time.UTC)
	at := func(s float64) time.Time { return t0.Add(time.Duration(s * float64(time.Second))) }
	ev := func(id, typ string, s float64, picks ...Pick) Event {
		return Event{ID: id, Type: typ, Time: at(s), Picks: picks}
	}
	p := func(sta, phase string, s float64) Pick {
		return Pick{SID: "FDSN:XX_" + sta + "_00_H_H_Z", Phase: phase, Time: at(s)}
	}
	left := []Event{
		ev("l1", "VTA", 0.5, p("STN01", "P", 1.0), p("STN01", "S", 2.0)),
		ev("l2", "VTB", 100, p("STN03", "P", 100.4)),
		ev("l3", "VTA", 200, p("STN01", "P", 200)), // no shared station with r3
		ev("l4", "MP", 300.2, p("STN01", "P", 300.5)),
		ev("l5", "MP", 301.0, p("STN01", "P", 301.2)),
	}
	right := []Event{
		ev("r1", "VTA", 0, p("STN01", "P", 0.8), p("STN01", "S", 2.5), p("STN06", "P", 1)),
		ev("r2", "VTA", 101.5, p("STN03", "P", 100.0)),
		ev("r3", "VTA", 200, p("STN05", "P", 200)),
		ev("r4", "MP", 300.0, p("STN01", "P", 300.3)),
		ev("r5", "LF", 900),
	}
	// r2's preferred origin is earlier than its event time.
	right[1].Origin = &Origin{Time: at(100.2)}
	c := compare(left, right, 2*time.Second, []string{"VTA", "VTB", "MP", "LF"})
	if c.Counts != (CompareCounts{Left: 5, Right: 5, Both: 3, OnlyLeft: 2, OnlyRight: 2}) {
		t.Fatalf("counts %+v", c.Counts)
	}
	got := map[string]string{}
	for _, m := range c.Matches {
		got[m.Left] = m.Right
	}
	// l4 is nearer r4 than l5 is, so l5 stays unmatched; l3 and r3 share no station.
	if got["l1"] != "r1" || got["l2"] != "r2" || got["l4"] != "r4" || len(got) != 3 {
		t.Fatalf("matches %v", c.Matches)
	}
	if !slicesEqual(c.OnlyLeft, []string{"l3", "l5"}) || !slicesEqual(c.OnlyRight, []string{"r3", "r5"}) {
		t.Fatalf("unmatched %v %v", c.OnlyLeft, c.OnlyRight)
	}
	if !slicesEqual(c.Types.Labels, []string{"VTA", "VTB", "MP"}) || c.Types.Matrix[0][0] != 1 || c.Types.Matrix[1][0] != 1 ||
		c.Types.Matrix[2][2] != 1 {
		t.Fatalf("confusion %+v", c.Types)
	}
	// P: l1-r1 +0.2, l2-r2 +0.4, l4-r4 +0.2; S: l1-r1 -0.5.
	pp, ps := c.Picks["P"], c.Picks["S"]
	if pp.Count != 3 || !near(pp.MedianS, 0.2) || !near(pp.P90AbsS, 0.4) || ps.Count != 1 || !near(ps.MedianS, -0.5) ||
		!near(ps.MedianAbsS, 0.5) {
		t.Fatalf("pick stats %+v", c.Picks)
	}
}

func near(a, b float64) bool { return a-b < 1e-6 && b-a < 1e-6 }

func slicesEqual(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
