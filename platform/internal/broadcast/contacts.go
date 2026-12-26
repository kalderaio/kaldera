package broadcast

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func (s *Service) contactRoutes(mux *http.ServeMux) {
	const list, update, del = "broadcast.contacts.list", "broadcast.contacts.update", "broadcast.contacts.delete"
	s.handle(mux, "GET /v1/contacts", list, func(c *call) {
		c.read(func(t tx) {
			w := loadWorld(t)
			out := make([]contactOut, len(w.contacts))
			for i, x := range w.contacts {
				out[i] = w.contactOut(x)
			}
			c.Reply(200, map[string]any{"contacts": out})
		})
	})
	s.handle(mux, "POST /v1/contacts", update, createContact)
	s.handle(mux, "GET /v1/contacts/duplicates", list, func(c *call) {
		c.read(func(t tx) {
			dismissed := map[string]bool{}
			for _, d := range all[map[string]string](t, kDismissed, docstore.Query{}) {
				dismissed[(*d)["id"]] = true
			}
			contacts := allContacts(t)
			slices.Reverse(contacts) // oldest first: the original record leads its cluster
			c.Reply(200, map[string]any{"duplicates": findDuplicates(contacts, dismissed)})
		})
	})
	s.handle(mux, "POST /v1/contacts/duplicates/dismiss", update, func(c *call) {
		ids := uniq(strList(c.decode(false)["contacts"], "contacts"))
		if len(ids) < 2 {
			api.BadField("contacts", "contacts must name at least two contacts")
		}
		c.write(func(t tx) {
			for i := range ids {
				for j := i + 1; j < len(ids); j++ {
					k := pairKey(ids[i], ids[j])
					t.Put(kDismissed, k, map[string]string{"id": k})
				}
			}
		})
		c.Audit("dismiss duplicates", nameOf("contact", ids[0]), "contacts", ids)
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/contacts/import", update, func(c *call) {
		body := c.decode(false)
		var res *importResult
		c.write(func(t tx) { res = c.importContacts(t, body) })
		c.Audit("import contacts", nameOf("contact", "import"), "created", res.Created, "updated", res.Updated, "skipped", res.Skipped, "errors", len(res.Errors))
		c.Reply(200, res)
	})
	s.handle(mux, "POST /v1/contacts/batch-update", update, func(c *call) {
		b := c.decode(false)
		ids := strList(b["ids"], "ids")
		add, remove := strList(b["add_groups"], "add_groups"), strList(b["remove_groups"], "remove_groups")
		updated := 0
		c.write(func(t tx) {
			for _, g := range append(slices.Clone(add), remove...) {
				if x, ok := get[Group](t, kGroups, g); !ok || x.Kind != "static" {
					api.Bad("group %s is not a group contacts can be added to", g)
				}
			}
			for _, id := range ids {
				x := mustContact(t, id)
				next := []string{}
				for _, g := range x.Groups {
					if !slices.Contains(remove, g) {
						next = append(next, g)
					}
				}
				next = uniq(append(next, add...))
				if strings.Join(next, ",") != strings.Join(x.Groups, ",") {
					x.Groups, x.UpdatedAt, x.UpdatedBy = next, c.Now, c.Actor
					putContact(t, x)
					c.history(t, x.ID, "updated", History{Fields: []string{"groups"}})
					updated++
				}
			}
		})
		c.Audit("update contacts", nameOf("contact", "batch"), "updated", updated, "add_groups", add, "remove_groups", remove)
		c.Reply(200, map[string]int{"updated": updated})
	})
	s.handle(mux, "POST /v1/contacts/batch-delete", del, func(c *call) {
		ids := uniq(strList(c.decode(false)["ids"], "ids"))
		c.write(func(t tx) {
			for _, id := range ids {
				mustContact(t, id)
			}
			removeContacts(t, ids)
		})
		c.Audit("delete contacts", nameOf("contact", "batch"), "ids", ids)
		c.Reply(200, map[string]int{"deleted": len(ids)})
	})
	s.handle(mux, "POST /v1/contacts/merge", update, func(c *call) {
		b := c.decode(false)
		var out contactOut
		c.write(func(t tx) { out = c.merge(t, b) })
		c.Audit("merge contacts", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "GET /v1/contacts/{id}", list, func(c *call) {
		c.read(func(t tx) {
			x := mustContact(t, c.Path("id"))
			c.Reply(200, loadWorld(t).contactOut(x))
		})
	})
	s.handle(mux, "GET /v1/contacts/{id}/activity", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, map[string]any{"activity": activity(t, c.Path("id"), c.Now)}) })
	})
	s.handle(mux, "PUT /v1/contacts/{id}", update, func(c *call) {
		b := c.decode(false)
		var out contactOut
		c.write(func(t tx) {
			x := mustContact(t, c.Path("id"))
			f := contactFields(t, b)
			var changed []string
			same := func(k string, a, b any) {
				ja, _ := json.Marshal(a)
				jb, _ := json.Marshal(b)
				if string(ja) != string(jb) {
					changed = append(changed, k)
				}
			}
			same("display_name", f.DisplayName, x.DisplayName)
			same("organisation_id", f.OrganisationID, x.OrganisationID)
			same("role", f.Role, x.Role)
			same("region", f.Region, x.Region)
			same("language", f.Language, x.Language)
			same("phones", f.Phones, x.Phones)
			same("emails", f.Emails, x.Emails)
			same("whatsapp", f.WhatsApp, x.WhatsApp)
			same("telegram", f.Telegram, x.Telegram)
			same("notes", f.Notes, x.Notes)
			same("groups", f.Groups, x.Groups)
			f.ID, f.Consent, f.CreatedAt, f.UpdatedAt, f.UpdatedBy = x.ID, x.Consent, x.CreatedAt, c.Now, c.Actor
			putContact(t, f)
			if len(changed) > 0 {
				c.history(t, x.ID, "updated", History{Fields: changed})
			}
			out = loadWorld(t).contactOut(f)
		})
		c.Audit("update contact", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "PUT /v1/contacts/{id}/consent/{channel}", update, func(c *call) {
		b := c.decode(false)
		var out contactOut
		c.write(func(t tx) {
			x := mustContact(t, c.Path("id"))
			ch := oneOf(c.Path("channel"), channelKinds, "channel", "")
			status := oneOf(b["status"], []string{"opted_in", "opted_out"}, "status", "")
			source := oneOf(b["source"], consentSources, "source", "manual")
			note := text(b["note"], "note", 500)
			x.Consent[ch] = Consent{Status: status, At: c.Now, Source: source}
			x.UpdatedAt = c.Now
			putContact(t, x)
			c.history(t, x.ID, "consent", History{Channel: &ch, Status: status, Source: source, Text: note})
			out = loadWorld(t).contactOut(x)
		})
		c.Audit("set consent", out.Name, "channel", c.Path("channel"))
		c.Reply(200, out)
	})
	s.handle(mux, "DELETE /v1/contacts/{id}", del, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			mustContact(t, id)
			removeContacts(t, []string{id})
		})
		c.Audit("delete contact", nameOf("contact", id))
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/organisations", list, func(c *call) {
		c.read(func(t tx) {
			w := loadWorld(t)
			out := []orgOut{}
			for _, o := range allOrgs(t) {
				out = append(out, w.orgOut(o))
			}
			c.Reply(200, map[string]any{"organisations": out})
		})
	})
	s.handle(mux, "POST /v1/organisations", update, func(c *call) {
		in := orgInput(c.decode(false))
		var out orgOut
		c.write(func(t tx) {
			uniqueOrg(t, in.DisplayName, "")
			in.ID, in.CreatedAt, in.UpdatedAt = api.NewID("org"), c.Now, c.Now
			t.Put(kOrgs, in.ID, in)
			out = loadWorld(t).orgOut(in)
		})
		c.Audit("create organisation", out.Name)
		c.Reply(201, out)
	})
	s.handle(mux, "GET /v1/organisations/{id}", list, func(c *call) {
		c.read(func(t tx) {
			o, ok := get[Organisation](t, kOrgs, c.Path("id"))
			if !ok {
				api.NotFound("organisation", c.Path("id"))
			}
			c.Reply(200, loadWorld(t).orgOut(o))
		})
	})
	s.handle(mux, "PUT /v1/organisations/{id}", update, func(c *call) {
		b := c.decode(false)
		var out orgOut
		c.write(func(t tx) {
			o, ok := get[Organisation](t, kOrgs, c.Path("id"))
			if !ok {
				api.NotFound("organisation", c.Path("id"))
			}
			in := orgInput(b)
			uniqueOrg(t, in.DisplayName, o.ID)
			in.ID, in.CreatedAt, in.UpdatedAt = o.ID, o.CreatedAt, c.Now
			t.Put(kOrgs, in.ID, in)
			out = loadWorld(t).orgOut(in)
		})
		c.Audit("update organisation", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "DELETE /v1/organisations/{id}", del, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			if _, ok := get[Organisation](t, kOrgs, id); !ok {
				api.NotFound("organisation", id)
			}
			t.Del(kOrgs, id)
			for _, x := range all[Contact](t, kContacts, docstore.Query{Where: map[string]string{"org_id": id}}) {
				x.OrganisationID = ""
				putContact(t, x)
			}
		})
		c.Audit("delete organisation", nameOf("contact_organisation", id))
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/groups", list, func(c *call) {
		c.read(func(t tx) {
			w := loadWorld(t)
			out := []groupOut{}
			for _, g := range allGroups(t) {
				out = append(out, w.groupOut(g))
			}
			c.Reply(200, map[string]any{"groups": out})
		})
	})
	s.handle(mux, "POST /v1/groups", update, func(c *call) {
		b := c.decode(false)
		var out groupOut
		c.write(func(t tx) {
			g := groupInput(t, b, "")
			g.ID, g.CreatedAt, g.UpdatedAt = api.NewID("g"), c.Now, c.Now
			t.Put(kGroups, g.ID, g)
			out = loadWorld(t).groupOut(g)
		})
		c.Audit("create group", out.Name)
		c.Reply(201, out)
	})
	s.handle(mux, "GET /v1/groups/{id}", list, func(c *call) {
		c.read(func(t tx) {
			g, ok := get[Group](t, kGroups, c.Path("id"))
			if !ok {
				api.NotFound("group", c.Path("id"))
			}
			c.Reply(200, loadWorld(t).groupOut(g))
		})
	})
	s.handle(mux, "PUT /v1/groups/{id}", update, func(c *call) {
		b := c.decode(false)
		var out groupOut
		c.write(func(t tx) {
			old, ok := get[Group](t, kGroups, c.Path("id"))
			if !ok {
				api.NotFound("group", c.Path("id"))
			}
			g := groupInput(t, b, old.ID)
			if g.Kind != old.Kind {
				api.BadField("kind", "a group cannot change between a list and a segment")
			}
			g.ID, g.CreatedAt, g.UpdatedAt = old.ID, old.CreatedAt, c.Now
			t.Put(kGroups, g.ID, g)
			out = loadWorld(t).groupOut(g)
		})
		c.Audit("update group", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "DELETE /v1/groups/{id}", del, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			if _, ok := get[Group](t, kGroups, id); !ok {
				api.NotFound("group", id)
			}
			for _, g := range allGroups(t) {
				if g.Rules != nil && slices.Contains(g.Rules.Groups, id) {
					api.Refuse(apierr.BroadcastGroupInUse, "a segment's rules use this group: change the segment first")
				}
			}
			t.Del(kGroups, id)
			for _, x := range allContacts(t) {
				if i := slices.Index(x.Groups, id); i >= 0 {
					x.Groups = slices.Delete(x.Groups, i, i+1)
					putContact(t, x)
				}
			}
		})
		c.Audit("delete group", nameOf("contact_group", id))
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/suppressions", list, func(c *call) {
		c.read(func(t tx) {
			out := []suppressionOut{}
			for _, x := range allSuppressions(t) {
				out = append(out, suppressionView(x))
			}
			c.Reply(200, map[string]any{"suppressions": out})
		})
	})
	s.handle(mux, "POST /v1/suppressions", update, func(c *call) {
		b := c.decode(false)
		channel := oneOf(b["channel"], channelKinds, "channel", "")
		address := text(b["address"], "address", 320)
		if !validAddress(channel, address) {
			api.BadField("address", "address is not a valid %s address", channel)
		}
		x := &Suppression{ID: api.NewID("sup"), Channel: channel, Address: normaliseAddress(channel, address), Reason: oneOf(b["reason"], suppressionWhy, "reason", "manual"),
			Note: text(b["note"], "note", 500), CreatedAt: c.Now, CreatedBy: c.Actor}
		c.write(func(t tx) { c.suppress(t, x, true) })
		c.Audit("suppress", nameOf("suppression", x.ID), "channel", channel)
		c.Reply(201, suppressionView(x))
	})
	s.handle(mux, "DELETE /v1/suppressions/{id}", update, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			if _, ok := get[Suppression](t, kSuppressions, id); !ok {
				api.NotFound("suppression", id)
			}
			t.Del(kSuppressions, id)
		})
		c.Audit("unsuppress", nameOf("suppression", id))
		c.Reply(204, nil)
	})
}

// suppress adds an address to the suppression list; strict refuses one already there.
func (c *call) suppress(t tx, x *Suppression, strict bool) bool {
	for _, s := range allSuppressions(t) {
		if s.Channel == x.Channel && s.Address == x.Address {
			if strict {
				api.Refuse(apierr.AlreadyExists, "this address is already suppressed")
			}
			return false
		}
	}
	t.Put(kSuppressions, x.ID, x)
	return true
}

func createContact(c *call) {
	b := c.decode(false)
	var out contactOut
	c.write(func(t tx) {
		x := contactFields(t, b)
		x.ID, x.CreatedAt, x.UpdatedAt, x.UpdatedBy = api.NewID("c"), c.Now, c.Now, c.Actor
		x.Consent = consentInput(b["consent"], c.Now)
		putContact(t, x)
		c.history(t, x.ID, "created", History{})
		for _, ch := range channelKinds {
			if v, ok := x.Consent[ch]; ok {
				c.history(t, x.ID, "consent", History{Channel: &ch, Status: v.Status, Source: v.Source})
			}
		}
		out = loadWorld(t).contactOut(x)
	})
	c.Audit("create contact", out.Name)
	c.Reply(201, out)
}

func (c *call) history(t tx, contactID, kind string, h History) {
	h.ID, h.ContactID, h.At, h.Kind = api.NewID("h"), contactID, c.Now, kind
	if h.Actor == "" {
		h.Actor = c.Actor
	}
	h.Fields = nonNil(h.Fields)
	t.Put(kHistory, h.ID, &h)
}

func contactFields(t tx, b map[string]any) *Contact {
	x := &Contact{DisplayName: required(b["display_name"], "display_name", 200)}
	if v := text(b["organisation_id"], "organisation_id", 200); v != "" {
		if _, ok := get[Organisation](t, kOrgs, v); !ok {
			api.BadField("organisation_id", "organisation %s does not exist", v)
		}
		x.OrganisationID = v
	}
	x.Phones = []Phone{}
	for i, p := range objList(b["phones"], "phones") {
		n := NormalisePhone(text(p["number"], fmt.Sprintf("phones[%d].number", i), 40))
		if n == "" {
			api.BadField(fmt.Sprintf("phones[%d].number", i), "phones[%d].number is not a phone number", i)
		}
		x.Phones = append(x.Phones, Phone{Label: oneOf(p["label"], phoneLabels, fmt.Sprintf("phones[%d].label", i), "mobile"), Number: n})
	}
	x.Emails = []Email{}
	for i, e := range objList(b["emails"], "emails") {
		a := strings.ToLower(text(e["address"], fmt.Sprintf("emails[%d].address", i), 320))
		if !isEmail(a) {
			api.BadField(fmt.Sprintf("emails[%d].address", i), "emails[%d].address is not an email address", i)
		}
		x.Emails = append(x.Emails, Email{Label: oneOf(e["label"], emailLabels, fmt.Sprintf("emails[%d].label", i), "work"), Address: a})
	}
	if wa := text(b["whatsapp"], "whatsapp", 40); wa != "" {
		if x.WhatsApp = NormalisePhone(wa); x.WhatsApp == "" {
			api.BadField("whatsapp", "whatsapp is not a phone number")
		}
	}
	x.Telegram = text(b["telegram"], "telegram", 40)
	if x.Telegram != "" && !isTelegram(x.Telegram) {
		api.BadField("telegram", "telegram must be an @username or a numeric chat id")
	}
	groups := uniq(strList(b["groups"], "groups"))
	for _, g := range groups {
		grp, ok := get[Group](t, kGroups, g)
		if !ok {
			api.BadField("groups", "group %s does not exist", g)
		}
		if grp.Kind != "static" {
			api.BadField("groups", "group %s is a segment: its members follow its rules", g)
		}
	}
	x.Groups = groups
	x.Role = text(b["role"], "role", 200)
	x.Region = text(b["region"], "region", 200)
	x.Language = oneOf(b["language"], languages, "language", "id")
	x.Notes = text(b["notes"], "notes", 4000)
	return x
}

func consentInput(v any, now time.Time) map[string]Consent {
	out := map[string]Consent{}
	m, ok := v.(map[string]any)
	if !ok {
		return out
	}
	for ch, raw := range m {
		kind := oneOf(ch, channelKinds, "consent channel", "")
		x, _ := raw.(map[string]any)
		out[kind] = Consent{Status: oneOf(x["status"], []string{"opted_in", "opted_out"}, "consent."+ch+".status", ""),
			Source: oneOf(x["source"], consentSources, "consent."+ch+".source", "form"), At: now}
	}
	return out
}

func removeContacts(t tx, ids []string) {
	t.Del(kContacts, ids...)
	for _, id := range ids {
		var hs []*History
		t.List(kHistory, docstore.Query{Where: map[string]string{"contact_id": id}}, &hs)
		for _, h := range hs {
			t.Del(kHistory, h.ID)
		}
	}
	for _, d := range all[map[string]string](t, kDismissed, docstore.Query{}) {
		k := (*d)["id"]
		a, b, _ := strings.Cut(k, "|")
		if slices.Contains(ids, a) || slices.Contains(ids, b) {
			t.Del(kDismissed, k)
		}
	}
}

type importResult struct {
	Created int           `json:"created"`
	Updated int           `json:"updated"`
	Skipped int           `json:"skipped"`
	Errors  []importError `json:"errors"`
}

type importError struct {
	Row   int    `json:"row"`
	Error string `json:"error"`
}

func (c *call) importContacts(t tx, b map[string]any) *importResult {
	raw, ok := b["contacts"].([]any)
	if !ok {
		api.BadField("contacts", "contacts must be a list")
	}
	if len(raw) > 5000 {
		api.BadField("contacts", "import at most 5000 contacts at a time")
	}
	mode := oneOf(b["on_duplicate"], []string{"skip", "update", "create"}, "on_duplicate", "skip")
	consent, _ := b["consent"].(map[string]any)
	var consentChannels []string
	for _, ch := range strList(consent["channels"], "consent.channels") {
		consentChannels = append(consentChannels, oneOf(ch, channelKinds, "consent.channels", ""))
	}
	consentSource := oneOf(consent["source"], consentSources, "consent.source", "import")
	res := &importResult{Errors: []importError{}}
	orgs, groups := allOrgs(t), allGroups(t)
	contacts := allContacts(t)
	for i, item := range raw {
		row := i + 1
		r, isObj := item.(map[string]any)
		if n, ok := r["row"].(float64); ok {
			row = int(n)
		}
		err := func() (err error) {
			defer func() {
				if v := recover(); v != nil {
					e, ok := v.(*api.Error)
					if !ok {
						panic(v)
					}
					err = e
				}
			}()
			if !isObj {
				api.Bad("the row must be an object")
			}
			orgID := ""
			if name := text(r["organisation_name"], "organisation_name", 200); name != "" {
				for _, o := range orgs {
					if strings.EqualFold(o.DisplayName, name) {
						orgID = o.ID
					}
				}
				if orgID == "" {
					o := &Organisation{ID: api.NewID("org"), DisplayName: name, Type: "other", Region: text(r["region"], "region", 200), CreatedAt: c.Now, UpdatedAt: c.Now}
					t.Put(kOrgs, o.ID, o)
					orgs = append(orgs, o)
					orgID = o.ID
				}
			}
			var groupIDs []any
			for _, gn := range strList(r["group_names"], "group_names") {
				name := strings.TrimSpace(gn)
				if name == "" {
					continue
				}
				var found *Group
				for _, g := range groups {
					if strings.EqualFold(g.DisplayName, name) {
						found = g
					}
				}
				if found != nil && found.Kind != "static" {
					api.Bad("group %s is a segment", name)
				}
				if found == nil {
					found = &Group{ID: api.NewID("g"), DisplayName: name, Colour: groupColours[len(groups)%len(groupColours)], Kind: "static", CreatedAt: c.Now, UpdatedAt: c.Now}
					t.Put(kGroups, found.ID, found)
					groups = append(groups, found)
				}
				groupIDs = append(groupIDs, found.ID)
			}
			fields := map[string]any{}
			for k, v := range r {
				fields[k] = v
			}
			fields["organisation_id"], fields["groups"] = orgID, groupIDs
			x := contactFields(t, fields)
			phones, emails := phonesOf(x), emailsOf(x)
			var existing *Contact
			for _, e := range contacts {
				if slices.ContainsFunc(phonesOf(e), func(p string) bool { return slices.Contains(phones, p) }) ||
					slices.ContainsFunc(emailsOf(e), func(a string) bool { return slices.Contains(emails, a) }) {
					existing = e
					break
				}
			}
			given := map[string]Consent{}
			for _, ch := range consentChannels {
				given[ch] = Consent{Status: "opted_in", At: c.Now, Source: consentSource}
			}
			switch {
			case existing != nil && mode == "skip":
				res.Skipped++
			case existing != nil && mode == "update":
				before, _ := json.Marshal(existing)
				var changed []string
				mark := func(k string, a, b any) {
					ja, _ := json.Marshal(a)
					jb, _ := json.Marshal(b)
					if string(ja) != string(jb) {
						changed = append(changed, k)
					}
				}
				var old Contact
				_ = json.Unmarshal(before, &old)
				if x.OrganisationID != "" {
					existing.OrganisationID = x.OrganisationID
				}
				existing.Role = firstNonEmpty(x.Role, existing.Role)
				existing.Region = firstNonEmpty(x.Region, existing.Region)
				for _, p := range x.Phones {
					if !slices.Contains(phonesOf(existing), p.Number) {
						existing.Phones = append(existing.Phones, p)
					}
				}
				for _, e := range x.Emails {
					if !slices.Contains(emailsOf(existing), e.Address) {
						existing.Emails = append(existing.Emails, e)
					}
				}
				existing.WhatsApp = firstNonEmpty(existing.WhatsApp, x.WhatsApp)
				existing.Telegram = firstNonEmpty(existing.Telegram, x.Telegram)
				existing.Groups = uniq(append(existing.Groups, x.Groups...))
				for ch, v := range given {
					if _, ok := existing.Consent[ch]; !ok {
						existing.Consent[ch] = v
					}
				}
				mark("organisation_id", existing.OrganisationID, old.OrganisationID)
				mark("role", existing.Role, old.Role)
				mark("region", existing.Region, old.Region)
				mark("phones", existing.Phones, old.Phones)
				mark("emails", existing.Emails, old.Emails)
				mark("whatsapp", existing.WhatsApp, old.WhatsApp)
				mark("telegram", existing.Telegram, old.Telegram)
				mark("groups", existing.Groups, old.Groups)
				existing.UpdatedAt, existing.UpdatedBy = c.Now, c.Actor
				putContact(t, existing)
				c.history(t, existing.ID, "updated", History{Fields: changed, Source: "import"})
				res.Updated++
			default:
				x.ID, x.Consent, x.CreatedAt, x.UpdatedAt, x.UpdatedBy = api.NewID("c"), given, c.Now, c.Now, c.Actor
				putContact(t, x)
				contacts = append(contacts, x)
				c.history(t, x.ID, "created", History{Source: "import"})
				res.Created++
			}
			return nil
		}()
		if err != nil {
			res.Errors = append(res.Errors, importError{Row: row, Error: err.Error()})
		}
	}
	return res
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}

func (c *call) merge(t tx, b map[string]any) contactOut {
	primary := mustContact(t, required(b["primary"], "primary", 200))
	var others []*Contact
	for _, id := range uniq(strList(b["others"], "others")) {
		if id != primary.ID {
			others = append(others, mustContact(t, id))
		}
	}
	if len(others) == 0 {
		api.BadField("others", "others must name at least one other contact")
	}
	var names []string
	for _, o := range others {
		for _, p := range o.Phones {
			if !slices.Contains(phonesOf(primary), p.Number) {
				primary.Phones = append(primary.Phones, p)
			}
		}
		for _, e := range o.Emails {
			if !slices.Contains(emailsOf(primary), e.Address) {
				primary.Emails = append(primary.Emails, e)
			}
		}
		primary.WhatsApp = firstNonEmpty(primary.WhatsApp, o.WhatsApp)
		primary.Telegram = firstNonEmpty(primary.Telegram, o.Telegram)
		primary.OrganisationID = firstNonEmpty(primary.OrganisationID, o.OrganisationID)
		primary.Role = firstNonEmpty(primary.Role, o.Role)
		primary.Region = firstNonEmpty(primary.Region, o.Region)
		primary.Groups = uniq(append(primary.Groups, o.Groups...))
		if o.Notes != "" {
			primary.Notes = strings.TrimSpace(strings.Join([]string{primary.Notes, o.Notes}, "\n"))
		}
		// The most recent decision on each channel wins.
		for _, ch := range channelKinds {
			oc, ok := o.Consent[ch]
			if pc, has := primary.Consent[ch]; ok && (!has || oc.At.After(pc.At)) {
				primary.Consent[ch] = oc
			}
		}
		var hs []*History
		t.List(kHistory, docstore.Query{Where: map[string]string{"contact_id": o.ID}}, &hs)
		for _, h := range hs {
			h.ContactID = primary.ID
			t.Put(kHistory, h.ID, h)
		}
		for _, r := range all[Recipient](t, kRecipients, docstore.Query{Where: map[string]string{"contact_id": o.ID}}) {
			r.ContactID = primary.ID
			t.Put(kRecipients, r.ID, r)
		}
		for _, r := range all[Reply](t, kReplies, docstore.Query{Where: map[string]string{"contact_id": o.ID}}) {
			r.ContactID = primary.ID
			t.Put(kReplies, r.ID, r)
		}
		names = append(names, o.DisplayName)
	}
	primary.UpdatedAt, primary.UpdatedBy = c.Now, c.Actor
	putContact(t, primary)
	c.history(t, primary.ID, "merged", History{Text: strings.Join(names, ", ")})
	ids := make([]string, len(others))
	for i, o := range others {
		ids[i] = o.ID
	}
	t.Del(kContacts, ids...)
	return loadWorld(t).contactOut(primary)
}

// activity is a contact's history with their messages and replies, newest first.
func activity(t tx, id string, now time.Time) []History {
	mustContact(t, id)
	var out []History
	for _, h := range all[History](t, kHistory, docstore.Query{Where: map[string]string{"contact_id": id}}) {
		out = append(out, *h)
	}
	titles := map[string]string{}
	title := func(bid string) string {
		if v, ok := titles[bid]; ok {
			return v
		}
		if b, ok := get[Broadcast](t, kBroadcasts, bid); ok {
			titles[bid] = b.Title
		}
		return titles[bid]
	}
	for _, r := range all[Recipient](t, kRecipients, docstore.Query{Where: map[string]string{"contact_id": id}}) {
		if len(r.Events) == 0 || r.Events[0].At.After(now) {
			continue
		}
		b, _ := get[Broadcast](t, kBroadcasts, r.BroadcastID)
		actor := ""
		if b != nil {
			actor = b.SentBy
		}
		ch := r.Channel
		out = append(out, History{ID: "msg-" + r.ID, At: r.Events[0].At, Kind: "message", Actor: actor, Fields: []string{}, Channel: &ch, Status: r.Status, Source: r.Reason,
			BroadcastID: r.BroadcastID, BroadcastTitle: title(r.BroadcastID)})
	}
	for _, r := range all[Reply](t, kReplies, docstore.Query{Where: map[string]string{"contact_id": id}}) {
		ch := r.Channel
		out = append(out, History{ID: "reply-" + r.ID, At: r.ReceivedAt, Kind: "reply", Fields: []string{}, Channel: &ch, Status: r.Kind, BroadcastID: r.BroadcastID,
			BroadcastTitle: title(r.BroadcastID), Text: r.Text})
	}
	slices.SortStableFunc(out, func(a, b History) int { return b.At.Compare(a.At) })
	for i := range out {
		out[i].Fields = nonNil(out[i].Fields)
	}
	return nonNil(out)
}

func orgInput(b map[string]any) *Organisation {
	o := &Organisation{DisplayName: required(b["display_name"], "display_name", 200)}
	o.Email = text(b["email"], "email", 320)
	if o.Email != "" && !isEmail(o.Email) {
		api.BadField("email", "email is not an email address")
	}
	if p := text(b["phone"], "phone", 40); p != "" {
		if o.Phone = NormalisePhone(p); o.Phone == "" {
			api.BadField("phone", "phone is not a phone number")
		}
	}
	o.Type = oneOf(b["type"], orgTypes, "type", "other")
	o.Region = text(b["region"], "region", 200)
	o.Website = text(b["website"], "website", 500)
	o.Notes = text(b["notes"], "notes", 4000)
	return o
}

func uniqueOrg(t tx, name, self string) {
	for _, o := range allOrgs(t) {
		if o.ID != self && strings.EqualFold(o.DisplayName, name) {
			api.Refuse(apierr.AlreadyExists, "an organisation named %s already exists", name)
		}
	}
}

func groupInput(t tx, b map[string]any, self string) *Group {
	g := &Group{DisplayName: required(b["display_name"], "display_name", 100)}
	groups := allGroups(t)
	for _, x := range groups {
		if x.ID != self && strings.EqualFold(x.DisplayName, g.DisplayName) {
			api.Refuse(apierr.AlreadyExists, "a group named %s already exists", g.DisplayName)
		}
	}
	g.Kind = oneOf(b["kind"], []string{"static", "dynamic"}, "kind", "static")
	if g.Kind == "dynamic" {
		r, _ := b["rules"].(map[string]any)
		rules := &Rules{Regions: strList(r["regions"], "rules.regions"), Organisations: strList(r["organisations"], "rules.organisations"),
			Groups: strList(r["groups"], "rules.groups")}
		for _, x := range strList(r["org_types"], "rules.org_types") {
			rules.OrgTypes = append(rules.OrgTypes, oneOf(x, orgTypes, "rules.org_types", ""))
		}
		for _, x := range strList(r["languages"], "rules.languages") {
			rules.Languages = append(rules.Languages, oneOf(x, languages, "rules.languages", ""))
		}
		for _, x := range strList(r["has_channel"], "rules.has_channel") {
			rules.HasChannel = append(rules.HasChannel, oneOf(x, channelKinds, "rules.has_channel", ""))
		}
		if rules.empty() {
			api.BadField("rules", "a segment needs at least one rule")
		}
		for _, id := range rules.Groups {
			if !slices.ContainsFunc(groups, func(x *Group) bool { return x.ID == id && x.Kind == "static" }) {
				api.BadField("rules.groups", "rules.groups: %s is not a group", id)
			}
		}
		rules.Regions, rules.OrgTypes, rules.Organisations, rules.Languages, rules.Groups, rules.HasChannel =
			nonNil(rules.Regions), nonNil(rules.OrgTypes), nonNil(rules.Organisations), nonNil(rules.Languages), nonNil(rules.Groups), nonNil(rules.HasChannel)
		g.Rules = rules
	}
	g.Description = text(b["description"], "description", 500)
	g.Colour = oneOf(b["colour"], groupColours, "colour", "slate")
	return g
}
