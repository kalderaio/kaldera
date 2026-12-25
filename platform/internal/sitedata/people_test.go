package sitedata

import (
	"context"
	"strings"
	"testing"
)

func agus(id string, emails, phones []any) map[string]any {
	return map[string]any{"id": id, "display_name": "Agus Salim", "language": "id", "emails": emails, "phones": phones}
}

func email(a string) []any { return []any{map[string]any{"label": "work", "address": a}} }
func phone(n string) []any { return []any{map[string]any{"label": "mobile", "number": n}} }

func recipient(id, address, contact string) map[string]any {
	return map[string]any{"id": id, "channel": "email", "address": address, "display_name": address, "kind": "vaac",
		"broadcast_contact_id": contact, "active": true}
}

// exportPeople exports broadcast and aviation from a site holding the given contacts, each the contact of one recipient.
func exportPeople(t *testing.T, contacts ...map[string]any) (*fakeSite, *Bundle, []string) {
	t.Helper()
	f := newFake()
	f.colls["/api/broadcast/v1/contacts"] = contacts
	for i, c := range contacts {
		r := recipient("rc-"+c["id"].(string), "r"+string(rune('a'+i))+"@example.org", c["id"].(string))
		f.colls["/api/aviation/v1/recipients"] = append(f.colls["/api/aviation/v1/recipients"], r)
	}
	s := fakeSiteFor(t, f)
	sel, _ := Select([]string{"broadcast", "aviation"})
	dir := t.TempDir()
	problems, err := Export(context.Background(), s, dir, sel, false)
	if err != nil {
		t.Fatal(err)
	}
	b, err := ReadBundle(dir)
	if err != nil {
		t.Fatal(err)
	}
	return f, b, problems
}

func refsOf(b *Bundle) map[string]any {
	out := map[string]any{}
	for _, r := range recs(b, "aviation", "recipients") {
		out[r["address"].(string)] = r["broadcast_contact"]
	}
	return out
}

func TestNamesakesRoundTrip(t *testing.T) {
	for _, tc := range []struct {
		name     string
		a, b     map[string]any
		keyA     string
		keyB     string
		resolveA string
	}{
		{"by email", agus("c1", email("Agus@Example.org "), phone("+628120000001")), agus("c2", email("agus.salim@example.org"), nil),
			"agus@example.org", "agus.salim@example.org", "AGUS@example.org"},
		{"by phone", agus("c1", nil, phone("0812-0000-0001")), agus("c2", nil, phone("+628120000002")),
			"+6281200000001", "+628120000002", "62 812 0000 0001"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, b, problems := exportPeople(t, tc.a, tc.b)
			if len(problems) > 0 {
				t.Fatalf("problems: %v", problems)
			}
			if got := refsOf(b); got["ra@example.org"] != tc.keyA || got["rb@example.org"] != tc.keyB {
				t.Fatalf("recipient references = %v", got)
			}
			s := NewSite(fakeSiteFor(t, f).C)
			got, err := plans(t, s, b, []string{"broadcast", "aviation"}, false)
			if err != nil {
				t.Fatal(err)
			}
			for area, p := range got {
				for _, it := range p.Items {
					if it.Action != Unchanged {
						t.Errorf("%s %s/%s: %s %s %v", area, it.Section, it.Key, it.Action, it.Note, it.Changes)
					}
				}
			}

			// Into an empty site, each recipient links to its own namesake; a reference may name a person by any
			// of their emails or phones, written as the site would.
			recipients := recs(b, "aviation", "recipients")
			recipients[0]["broadcast_contact"] = tc.resolveA
			empty := newFake()
			if _, err := plans(t, fakeSiteFor(t, empty), b, []string{"broadcast", "aviation"}, true); err != nil {
				t.Fatal(err)
			}
			cs := empty.colls["/api/broadcast/v1/contacts"]
			if len(cs) != 2 {
				t.Fatalf("contacts = %v", cs)
			}
			ids := map[string]string{}
			for _, c := range cs {
				ids[contactPerson(c).Key()] = c["id"].(string)
			}
			for _, r := range empty.colls["/api/aviation/v1/recipients"] {
				want := ids[tc.keyA]
				if r["address"] == "rb@example.org" {
					want = ids[tc.keyB]
				}
				if r["broadcast_contact_id"] != want {
					t.Errorf("recipient %s → %v, want %s", r["address"], r["broadcast_contact_id"], want)
				}
			}
		})
	}
}

func TestNamesakesWithoutEmailOrPhoneAreBlocked(t *testing.T) {
	_, b, problems := exportPeople(t, agus("c1", nil, nil), agus("c2", []any{}, []any{}))
	want := `contacts[0] "Agus Salim" and contacts[1] "Agus Salim" are named "Agus Salim" with no email or phone: give one of them an email or a phone`
	if !anyContains(problems, want) {
		t.Fatalf("problems = %v", problems)
	}
	if _, err := plans(t, NewSite(&Client{}), b, []string{"broadcast"}, false); err == nil || !strings.Contains(err.Error(), want) {
		t.Fatalf("import err = %v", err)
	}

	// A bundle naming one of them finds two on the site.
	f := newFake()
	f.colls["/api/broadcast/v1/contacts"] = []map[string]any{agus("c1", nil, nil), agus("c2", nil, nil)}
	one := &Bundle{Files: map[string]*File{"broadcast": {Area: "broadcast", Body: map[string]any{
		"contacts": []any{map[string]any{"display_name": "Agus Salim", "notes": "x"}}}}}}
	got, err := plans(t, fakeSiteFor(t, f), one, []string{"broadcast"}, true)
	if err != nil {
		t.Fatal(err)
	}
	it := item(got["broadcast"], "contacts", "Agus Salim")
	if it == nil || it.Action != Blocked || !strings.Contains(it.Note, `"Agus Salim" (id c1) and "Agus Salim" (id c2)`) ||
		!strings.Contains(it.Note, "give one of them an email or a phone") {
		t.Fatalf("item = %+v", it)
	}
	if len(f.writes) != 0 {
		t.Errorf("writes: %v", f.writes)
	}
}

func TestSharedEmailIsBlocked(t *testing.T) {
	_, _, problems := exportPeople(t, agus("c1", email("agus@example.org"), nil), agus("c2", email("AGUS@example.org"), nil))
	if !anyContains(problems, "share the email agus@example.org: give one of them a different first email") {
		t.Fatalf("problems = %v", problems)
	}
}

func TestReferenceByAmbiguousNameIsBlocked(t *testing.T) {
	_, b, problems := exportPeople(t, agus("c1", email("agus@example.org"), nil), agus("c2", nil, phone("+628120000002")))
	if len(problems) > 0 {
		t.Fatalf("problems: %v", problems)
	}
	recs(b, "aviation", "recipients")[0]["broadcast_contact"] = "Agus Salim"
	errs := Validate(b)
	want := `recipients[0]: broadcast_contact "Agus Salim" could be any of 2 contacts: "Agus Salim" <+628120000002>, "Agus Salim" <agus@example.org>; refer to one by its email or phone`
	if !anyContains(errs, want) {
		t.Fatalf("errs = %v", errs)
	}

	// Without the contacts in the bundle, the site resolves the reference and finds the same two.
	delete(b.Files, "broadcast")
	f := newFake()
	f.colls["/api/broadcast/v1/contacts"] = []map[string]any{agus("c1", email("agus@example.org"), nil), agus("c2", nil, phone("+628120000002"))}
	got, err := plans(t, fakeSiteFor(t, f), b, []string{"aviation"}, true)
	if err != nil {
		t.Fatal(err)
	}
	it := item(got["aviation"], "recipients", "email/ra@example.org")
	if it == nil || !strings.Contains(it.Error, "could be any of 2 contacts") {
		t.Fatalf("item = %+v", it)
	}
}

func TestPersonKey(t *testing.T) {
	for _, tc := range []struct {
		p    Person
		want string
	}{
		{Person{Name: "A", Emails: []string{" A@B.org "}, Phones: []string{"0812"}}, "a@b.org"},
		{Person{Name: "A", Emails: []string{""}, Phones: []string{"0812 0000 0001"}}, "+6281200000001"},
		{Person{Name: " A "}, "A"},
	} {
		if got := tc.p.Key(); got != tc.want {
			t.Errorf("%+v: %q, want %q", tc.p, got, tc.want)
		}
	}
}

func anyContains(l []string, s string) bool {
	for _, x := range l {
		if strings.Contains(x, s) {
			return true
		}
	}
	return false
}
