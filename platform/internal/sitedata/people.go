package sitedata

import (
	"fmt"
	"slices"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/broadcast"
)

// Person is what tells people apart. A bundle names a person by their email when they have one, else by their
// phone, else by their name.
type Person struct {
	Name   string
	Emails []string
	Phones []string
}

func normEmail(s string) string { return strings.ToLower(strings.TrimSpace(s)) }

func normPhone(s string) string {
	if n := broadcast.NormalisePhone(s); n != "" {
		return n
	}
	return strings.TrimSpace(s)
}

func (p Person) Key() string {
	k, _ := p.keyBy()
	return k
}

func (p Person) keyBy() (key, by string) {
	for _, e := range p.Emails {
		if e = normEmail(e); e != "" {
			return e, "email"
		}
	}
	for _, ph := range p.Phones {
		if ph = normPhone(ph); ph != "" {
			return ph, "phone"
		}
	}
	return strings.TrimSpace(p.Name), "name"
}

// answersTo is whether a reference names this person by their name or any of their emails or phones.
func (p Person) answersTo(ref string) bool {
	if strings.TrimSpace(p.Name) == strings.TrimSpace(ref) {
		return true
	}
	if slices.ContainsFunc(p.Emails, func(e string) bool { return e != "" && normEmail(e) == normEmail(ref) }) {
		return true
	}
	return slices.ContainsFunc(p.Phones, func(ph string) bool { return ph != "" && normPhone(ph) == normPhone(ref) })
}

func (p Person) String() string {
	switch k, by := p.keyBy(); by {
	case "name":
		return fmt.Sprintf("%q (no email or phone)", p.Name)
	default:
		return fmt.Sprintf("%q <%s>", p.Name, k)
	}
}

// clash says why records sharing a person's key cannot be told apart, and how to fix it.
func (p Person) clash(which string) string {
	k, by := p.keyBy()
	switch by {
	case "email":
		return fmt.Sprintf("%s share the email %s: give one of them a different first email", which, k)
	case "phone":
		return fmt.Sprintf("%s have no email and share the phone %s: give one of them an email or a different first phone", which, k)
	}
	return fmt.Sprintf("%s are named %q with no email or phone: give one of them an email or a phone", which, k)
}

// contactPerson reads a broadcast contact in the bundle's form.
func contactPerson(rec map[string]any) Person {
	return Person{Name: scalar(rec["display_name"]), Emails: listField(rec["emails"], "address"),
		Phones: listField(rec["phones"], "number")}
}

func listField(v any, field string) []string {
	l, _ := v.([]any)
	out := make([]string, 0, len(l))
	for _, x := range l {
		switch e := x.(type) {
		case map[string]any:
			out = append(out, scalar(e[field]))
		case string:
			out = append(out, e)
		}
	}
	return out
}

// lookup finds the records a reference names: the record with that key, or, for people when no key matches, every
// person who answers to it.
func (c *Collection) lookup(ref string, keys []string, recs []map[string]any) []int {
	var out []int
	for i, k := range keys {
		if k == ref {
			out = append(out, i)
		}
	}
	if len(out) > 0 || c.Person == nil {
		return out
	}
	for i, r := range recs {
		if c.Person(r).answersTo(ref) {
			out = append(out, i)
		}
	}
	return out
}

// ambiguous says that a reference names several records, which ones, and how to tell them apart.
func (c *Collection) ambiguous(ref string, recs []map[string]any) string {
	if c.Person == nil {
		return fmt.Sprintf("%q names %d %s; rename them so each is distinct", ref, len(recs), c.Section)
	}
	names := make([]string, len(recs))
	for i, r := range recs {
		names[i] = c.Person(r).String()
	}
	msg := fmt.Sprintf("%q could be any of %d %s: %s", ref, len(recs), c.Section, strings.Join(names, ", "))
	if k := c.Person(recs[0]).Key(); k == ref {
		return msg + "; " + c.Person(recs[0]).clash("they")
	}
	return msg + "; refer to one by its email or phone"
}

func (ix *index) keysRecs() ([]string, []map[string]any) {
	keys := make([]string, len(ix.recs))
	recs := make([]map[string]any, len(ix.recs))
	for i, sr := range ix.recs {
		keys[i], recs[i] = sr.Key, sr.Rec
	}
	return keys, recs
}

func pick(recs []map[string]any, at []int) []map[string]any {
	out := make([]map[string]any, len(at))
	for i, j := range at {
		out[i] = recs[j]
	}
	return out
}

// bundleClash says that records i and j of a file share a key.
func (c *Collection) bundleClash(recs []map[string]any, j, i int) string {
	if c.Person == nil {
		return fmt.Sprintf("%q appears twice", c.keyOf(recs[i]))
	}
	which := fmt.Sprintf("%s[%d] %q and %s[%d] %q", c.Section, j, c.Person(recs[j]).Name, c.Section, i, c.Person(recs[i]).Name)
	return c.Person(recs[i]).clash(which)
}

// siteClash says that several site records share the key a bundle record has.
func (c *Collection) siteClash(m []*siteRec) string {
	if c.Person == nil {
		return fmt.Sprintf("%d records on the site have this key; rename them first", len(m))
	}
	names := make([]string, len(m))
	for i, sr := range m {
		names[i] = fmt.Sprintf("%q (id %s)", c.Person(sr.Rec).Name, sr.ID)
	}
	return c.Person(m[0].Rec).clash(fmt.Sprintf("%d %s on the site, %s,", len(m), c.Section, strings.Join(names, " and "))) +
		" on the site first"
}
