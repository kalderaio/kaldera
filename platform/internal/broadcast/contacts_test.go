package broadcast

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestContactsAreForOperatorsOnly(t *testing.T) {
	fx := newFixture(t)
	fx.must(200, "GET", "/v1/contacts", operatorTok, nil)
	for _, tok := range []string{analystTok, viewerTok} {
		fx.refused(403, "forbidden", "GET", "/v1/contacts", tok, nil)
		fx.refused(403, "forbidden", "GET", "/v1/organisations", tok, nil)
		fx.refused(403, "forbidden", "POST", "/v1/contacts", tok, map[string]any{"display_name": "x"})
	}
	fx.refused(401, "unauthorized", "GET", "/v1/contacts", "", nil)
	// Templates may be read by analysts and operators, not by viewers; channels and broadcasts are for operators.
	fx.must(200, "GET", "/v1/templates", analystTok, nil)
	fx.must(200, "GET", "/v1/templates", operatorTok, nil)
	fx.refused(403, "forbidden", "GET", "/v1/templates", viewerTok, nil)
	fx.refused(403, "forbidden", "GET", "/v1/broadcasts", analystTok, nil)
}

func TestContactLifecycle(t *testing.T) {
	fx := newFixture(t)
	fx.refused(422, "display_name is required", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": " "})
	fx.refused(422, "phones[0].number is not a phone number", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": "A", "phones": []any{map[string]any{"number": "12"}}})
	fx.refused(422, "emails[0].address is not an email address", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": "A", "emails": []any{map[string]any{"address": "nope"}}})
	fx.refused(422, "telegram must be an @username or a numeric chat id", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": "A", "telegram": "@x"})
	fx.refused(422, "organisation org-none does not exist", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": "A", "organisation_id": "org-none"})
	fx.refused(422, "is a segment", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": "A", "groups": []string{"g-krb3"}})
	fx.refused(422, "language must be one of id, en", "POST", "/v1/contacts", operatorTok, map[string]any{"display_name": "A", "language": "fr"})

	c := fx.must(201, "POST", "/v1/contacts", operatorTok, map[string]any{
		"display_name": "Ayu Lestari", "organisation_id": "org-village1", "region": "Village 1", "language": "en",
		"phones":   []any{map[string]any{"label": "mobile", "number": "0812-0000-7777"}},
		"emails":   []any{map[string]any{"label": "work", "address": "Ayu@Example.org"}},
		"whatsapp": "62 812 0000 7777", "telegram": "@ayu_lestari", "groups": []string{"g-staff"},
		"consent": map[string]any{"whatsapp": map[string]any{"status": "opted_in", "source": "written"}},
		// The author is the token's person, never the body's.
		"updated_by": "someone@else.example",
	})
	id := c["id"].(string)
	if c["name"] != "//broadcast.openkaldera.org/contacts/"+id || c["organisation_name"] != "Village 1 Office" || c["updated_by"] != operator {
		t.Fatalf("contact: %v", c)
	}
	if objs(c["phones"])[0]["number"] != "+6281200007777" || c["whatsapp"] != "+6281200007777" || objs(c["emails"])[0]["address"] != "ayu@example.org" {
		t.Fatalf("addresses are not normalised: %v", c)
	}
	if c["consent"].(map[string]any)["whatsapp"].(map[string]any)["source"] != "written" {
		t.Fatalf("consent: %v", c["consent"])
	}

	fx.advance(time.Second)
	up := fx.must(200, "PUT", "/v1/contacts/"+id, operatorTok, map[string]any{"display_name": "Ayu Lestari", "organisation_id": nil, "role": "Coordinator",
		"language": "en", "phones": c["phones"], "emails": c["emails"], "whatsapp": c["whatsapp"], "telegram": c["telegram"], "groups": []string{}})
	if up["organisation_id"] != nil || up["role"] != "Coordinator" || len(up["consent"].(map[string]any)) != 1 {
		t.Fatalf("update: %v", up)
	}
	fx.advance(time.Second)
	fx.must(200, "PUT", "/v1/contacts/"+id+"/consent/email", operatorTok, map[string]any{"status": "opted_out", "note": "asked by phone"})
	fx.refused(422, "status must be one of", "PUT", "/v1/contacts/"+id+"/consent/sms", operatorTok, map[string]any{"status": "maybe"})
	fx.refused(422, "channel must be one of", "PUT", "/v1/contacts/"+id+"/consent/fax", operatorTok, map[string]any{"status": "opted_in"})

	act := objs(fx.must(200, "GET", "/v1/contacts/"+id+"/activity", operatorTok, nil)["activity"])
	kinds := []string{}
	for _, a := range act {
		kinds = append(kinds, a["kind"].(string))
	}
	if k := strings.Join(kinds, ","); !strings.HasPrefix(k, "consent,updated,") || !strings.Contains(k, "created") {
		t.Fatalf("activity, newest first: %v", kinds)
	}
	if act[0]["text"] != "asked by phone" || act[0]["actor"] != operator || !strings.Contains(fmt.Sprint(act[1]["fields"]), "role") {
		t.Fatalf("activity details: %v", act[:2])
	}

	fx.refused(403, "forbidden", "DELETE", "/v1/contacts/"+id, analystTok, nil)
	fx.must(204, "DELETE", "/v1/contacts/"+id, operatorTok, nil)
	fx.refused(404, "contact "+id+" not found", "GET", "/v1/contacts/"+id, operatorTok, nil)
	fx.refused(404, "not found", "GET", "/v1/contacts/"+id+"/activity", operatorTok, nil)
}

func TestOrganisationsAndGroups(t *testing.T) {
	fx := newFixture(t)
	fx.refused(409, "already exists", "POST", "/v1/organisations", operatorTok, map[string]any{"display_name": "village 1 office"})
	fx.refused(422, "type must be one of", "POST", "/v1/organisations", operatorTok, map[string]any{"display_name": "X", "type": "bank"})
	o := fx.must(201, "POST", "/v1/organisations", operatorTok, map[string]any{"display_name": "Pos Pantau", "type": "observatory", "phone": "0812 0000 0001"})
	if o["phone"] != "+6281200000001" || num(o["contact_count"]) != 0 {
		t.Fatalf("organisation: %v", o)
	}
	k := fx.must(200, "GET", "/v1/organisations/org-village1", operatorTok, nil)
	if num(k["contact_count"]) != 3 {
		t.Fatalf("village1 contacts: %v", k["contact_count"])
	}
	fx.must(204, "DELETE", "/v1/organisations/org-village1", operatorTok, nil)
	if c := fx.must(200, "GET", "/v1/contacts/c-1012", operatorTok, nil); c["organisation_id"] != nil {
		t.Fatal("the organisation's contacts keep living without it")
	}

	fx.refused(422, "a segment needs at least one rule", "POST", "/v1/groups", operatorTok, map[string]any{"display_name": "Empty", "kind": "dynamic", "rules": map[string]any{}})
	fx.refused(422, "rules.groups: g-krb3 is not a group", "POST", "/v1/groups", operatorTok, map[string]any{"display_name": "S", "kind": "dynamic", "rules": map[string]any{"groups": []string{"g-krb3"}}})
	fx.refused(409, "already exists", "POST", "/v1/groups", operatorTok, map[string]any{"display_name": "SCHOOLS"})
	seg := fx.must(201, "POST", "/v1/groups", operatorTok, map[string]any{"display_name": "Staff on Telegram", "kind": "dynamic", "colour": "teal",
		"rules": map[string]any{"groups": []string{"g-staff"}, "has_channel": []string{"telegram"}}})
	if num(seg["member_count"]) != 3 {
		t.Fatalf("staff with telegram: %v", seg["member_count"])
	}
	fx.refused(422, "cannot change between a list and a segment", "PUT", "/v1/groups/"+seg["id"].(string), operatorTok, map[string]any{"display_name": "x", "kind": "static"})
	fx.refused(409, "a segment's rules use this group", "DELETE", "/v1/groups/g-staff", operatorTok, nil)
	fx.must(204, "DELETE", "/v1/groups/"+seg["id"].(string), operatorTok, nil)
	fx.must(204, "DELETE", "/v1/groups/g-staff", operatorTok, nil)
	if c := fx.must(200, "GET", "/v1/contacts/c-1006", operatorTok, nil); strings.Contains(fmt.Sprint(c["groups"]), "g-staff") {
		t.Fatal("contacts lose a deleted group")
	}
	krb := fx.must(200, "GET", "/v1/groups/g-krb3", operatorTok, nil)
	if num(krb["member_count"]) != 22 {
		t.Fatalf("hazard zone III: %v", krb["member_count"])
	}
}

func TestBatchUpdateAndDelete(t *testing.T) {
	fx := newFixture(t)
	fx.refused(422, "not a group contacts can be added to", "POST", "/v1/contacts/batch-update", operatorTok, map[string]any{"ids": []string{"c-1001"}, "add_groups": []string{"g-krb3"}})
	fx.refused(404, "contact c-9 not found", "POST", "/v1/contacts/batch-update", operatorTok, map[string]any{"ids": []string{"c-9"}, "add_groups": []string{"g-media"}})
	out := fx.must(200, "POST", "/v1/contacts/batch-update", operatorTok, map[string]any{"ids": []string{"c-1001", "c-1002", "c-1011"}, "add_groups": []string{"g-media"}, "remove_groups": []string{"g-responders"}})
	if num(out["updated"]) != 2 { // Nur Aini was already in media and not a responder
		t.Fatalf("updated: %v", out)
	}
	if g := fmt.Sprint(fx.must(200, "GET", "/v1/contacts/c-1001", operatorTok, nil)["groups"]); g != "[g-leadership g-media]" {
		t.Fatalf("groups: %s", g)
	}
	fx.refused(403, "forbidden", "POST", "/v1/contacts/batch-delete", analystTok, map[string]any{"ids": []string{"c-1001"}})
	fx.refused(404, "not found", "POST", "/v1/contacts/batch-delete", operatorTok, map[string]any{"ids": []string{"c-1001", "c-nope"}})
	if out := fx.must(200, "POST", "/v1/contacts/batch-delete", operatorTok, map[string]any{"ids": []string{"c-1001", "c-1002"}}); num(out["deleted"]) != 2 {
		t.Fatal(out)
	}
}

func TestSuppressions(t *testing.T) {
	fx := newFixture(t)
	fx.refused(422, "address is not a valid sms address", "POST", "/v1/suppressions", operatorTok, map[string]any{"channel": "sms", "address": "abc"})
	s := fx.must(201, "POST", "/v1/suppressions", operatorTok, map[string]any{"channel": "sms", "address": "0812-0000-1001", "reason": "complaint"})
	if s["address"] != "+6281200001001" || s["created_by"] != operator || !strings.HasPrefix(s["name"].(string), "//broadcast.openkaldera.org/suppressions/") {
		t.Fatalf("suppression: %v", s)
	}
	fx.refused(409, "already suppressed", "POST", "/v1/suppressions", operatorTok, map[string]any{"channel": "sms", "address": "+62 812 0000 1001"})
	p := fx.must(200, "POST", "/v1/audience/preview", operatorTok, map[string]any{"audience": map[string]any{"contacts": []string{"c-1001"}}, "channels": []string{"sms"}})
	if num(p["channels"].(map[string]any)["sms"].(map[string]any)["suppressed"]) != 1 {
		t.Fatalf("a suppressed address is left out: %v", p)
	}
	fx.must(204, "DELETE", "/v1/suppressions/"+s["id"].(string), operatorTok, nil)
	fx.refused(404, "not found", "DELETE", "/v1/suppressions/"+s["id"].(string), operatorTok, nil)
	if n := len(objs(fx.must(200, "GET", "/v1/suppressions", operatorTok, nil)["suppressions"])); n != 3 {
		t.Fatalf("suppressions: %d", n)
	}
}

func TestDuplicatesDismissAndMerge(t *testing.T) {
	fx := newFixture(t)
	dups := objs(fx.must(200, "GET", "/v1/contacts/duplicates", operatorTok, nil)["duplicates"])
	found := map[string]string{}
	for _, d := range dups {
		found[strings.Join(strs(d["contacts"]), ",")] = strings.Join(strs(d["reasons"]), ",")
	}
	// Ibu Sri Wahyuni shares Sri Wahyuni's number; the second Agus Salim shares the first one's email address.
	if found["c-1014,c-1015"] != "same_phone,similar_name" || !strings.Contains(found["c-1019,c-1020"], "same_email") {
		t.Fatalf("duplicates: %v", found)
	}
	fx.refused(422, "at least two contacts", "POST", "/v1/contacts/duplicates/dismiss", operatorTok, map[string]any{"contacts": []string{"c-1019"}})
	fx.must(204, "POST", "/v1/contacts/duplicates/dismiss", operatorTok, map[string]any{"contacts": []string{"c-1019", "c-1020"}})
	for _, d := range objs(fx.must(200, "GET", "/v1/contacts/duplicates", operatorTok, nil)["duplicates"]) {
		if strings.Contains(fmt.Sprint(d["contacts"]), "c-1019") {
			t.Fatal("a dismissed pair is left out")
		}
	}

	// The other record opted out of SMS more recently: on the merged contact that decision wins.
	fx.must(200, "PUT", "/v1/contacts/c-1015/consent/sms", operatorTok, map[string]any{"status": "opted_out", "source": "verbal"})
	fx.refused(422, "others must name at least one other contact", "POST", "/v1/contacts/merge", operatorTok, map[string]any{"primary": "c-1014", "others": []string{"c-1014"}})
	fx.refused(404, "contact c-0 not found", "POST", "/v1/contacts/merge", operatorTok, map[string]any{"primary": "c-1014", "others": []string{"c-0"}})
	fx.advance(time.Second)
	m := fx.must(200, "POST", "/v1/contacts/merge", operatorTok, map[string]any{"primary": "c-1014", "others": []string{"c-1015"}})
	if m["consent"].(map[string]any)["sms"].(map[string]any)["status"] != "opted_out" || !strings.Contains(m["notes"].(string), "2024 village list") {
		t.Fatalf("merged: %v", m)
	}
	fx.refused(404, "not found", "GET", "/v1/contacts/c-1015", operatorTok, nil)
	act := objs(fx.must(200, "GET", "/v1/contacts/c-1014/activity", operatorTok, nil)["activity"])
	if act[0]["kind"] != "merged" || act[0]["text"] != "Ibu Sri Wahyuni" {
		t.Fatalf("merge in the history: %v", act[0])
	}
}

func TestImport(t *testing.T) {
	fx := newFixture(t)
	rows := []any{
		map[string]any{"row": 2, "display_name": "New Person", "organisation_name": "village 1 office", "phones": []any{map[string]any{"number": "081200005001"}}, "group_names": []string{"Schools", "Night shift"}},
		map[string]any{"row": 3, "display_name": "Rina again", "emails": []any{map[string]any{"address": "rina.kusumawati@dmo-town1.example.org"}}, "role": "ignored on skip"},
		map[string]any{"row": 4, "display_name": "", "phones": []any{map[string]any{"number": "081200005002"}}},
		map[string]any{"row": 5, "display_name": "Bad group", "group_names": []string{"Hazard zone III villages"}},
		map[string]any{"row": 6, "display_name": "New Org Person", "organisation_name": "Radio Baru", "emails": []any{map[string]any{"address": "x@radio-baru.example.org"}}},
	}
	res := fx.must(200, "POST", "/v1/contacts/import", operatorTok, map[string]any{"contacts": rows, "consent": map[string]any{"channels": []string{"sms"}, "source": "written"}})
	if num(res["created"]) != 2 || num(res["skipped"]) != 1 || num(res["updated"]) != 0 {
		t.Fatalf("import: %v", res)
	}
	errs := objs(res["errors"])
	if len(errs) != 2 || num(errs[0]["row"]) != 4 || errs[0]["error"] != "display_name is required" || num(errs[1]["row"]) != 5 || !strings.Contains(errs[1]["error"].(string), "is a segment") {
		t.Fatalf("errors: %v", errs)
	}
	var created map[string]any
	for _, c := range objs(fx.must(200, "GET", "/v1/contacts", operatorTok, nil)["contacts"]) {
		if c["display_name"] == "New Person" {
			created = c
		}
	}
	if created["organisation_id"] != "org-village1" || len(strs(created["groups"])) != 2 || created["consent"].(map[string]any)["sms"].(map[string]any)["source"] != "written" {
		t.Fatalf("imported contact: %v", created)
	}
	if fx.must(200, "GET", "/v1/organisations", operatorTok, nil); !strings.Contains(fmt.Sprint(fx.must(200, "GET", "/v1/organisations", operatorTok, nil)), "Radio Baru") {
		t.Fatal("an unknown organisation is created")
	}

	// update adds what is new and fills empty fields; an existing contact's own consent decisions win.
	res = fx.must(200, "POST", "/v1/contacts/import", operatorTok, map[string]any{"on_duplicate": "update", "consent": map[string]any{"channels": []string{"sms", "telegram"}},
		"contacts": []any{map[string]any{"display_name": "Puji", "phones": []any{map[string]any{"number": "+6281200001018"}, map[string]any{"label": "home", "number": "+6281200006000"}}, "telegram": "@puji_astuti"}}})
	if num(res["updated"]) != 1 {
		t.Fatalf("update: %v", res)
	}
	p := fx.must(200, "GET", "/v1/contacts/c-1018", operatorTok, nil)
	consent := p["consent"].(map[string]any)
	if len(objs(p["phones"])) != 2 || p["telegram"] != "@puji_astuti" || consent["sms"].(map[string]any)["status"] != "opted_out" || consent["telegram"].(map[string]any)["source"] != "import" {
		t.Fatalf("updated contact: %v", p)
	}
	res = fx.must(200, "POST", "/v1/contacts/import", operatorTok, map[string]any{"on_duplicate": "create", "contacts": []any{map[string]any{"display_name": "Puji copy", "phones": []any{map[string]any{"number": "+6281200001018"}}}}})
	if num(res["created"]) != 1 {
		t.Fatalf("create: %v", res)
	}
	fx.refused(422, "contacts must be a list", "POST", "/v1/contacts/import", operatorTok, map[string]any{"contacts": "x"})
	big := make([]any, 5001)
	for i := range big {
		big[i] = map[string]any{"display_name": "x"}
	}
	fx.refused(422, "at most 5000", "POST", "/v1/contacts/import", operatorTok, map[string]any{"contacts": big})
}
