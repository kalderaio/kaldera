package broadcast

import (
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// Typed access over a transaction, and the documents as the contract shows them.

func get[T any](t tx, k docstore.Kind, id string) (*T, bool) {
	var x T
	if id == "" || !t.Get(k, id, &x) {
		return nil, false
	}
	return &x, true
}

func all[T any](t tx, k docstore.Kind, q docstore.Query) []*T {
	var out []*T
	t.List(k, q, &out)
	return out
}

func allContacts(t tx) []*Contact {
	out := all[Contact](t, kContacts, docstore.Query{})
	slices.SortFunc(out, func(a, b *Contact) int {
		if c := b.CreatedAt.Compare(a.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

func putContact(t tx, c *Contact) {
	c.Phones, c.Emails, c.Groups = nonNil(c.Phones), nonNil(c.Emails), nonNil(c.Groups)
	if c.Consent == nil {
		c.Consent = map[string]Consent{}
	}
	t.Put(kContacts, c.ID, c)
}

func mustContact(t tx, id string) *Contact {
	c, ok := get[Contact](t, kContacts, id)
	if !ok {
		api.NotFound("contact", id)
	}
	return c
}

func allOrgs(t tx) []*Organisation {
	out := all[Organisation](t, kOrgs, docstore.Query{})
	slices.SortFunc(out, func(a, b *Organisation) int { return strings.Compare(a.DisplayName, b.DisplayName) })
	return out
}

func allGroups(t tx) []*Group {
	out := all[Group](t, kGroups, docstore.Query{})
	slices.SortFunc(out, func(a, b *Group) int {
		if c := a.CreatedAt.Compare(b.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out
}

func allTemplates(t tx) []*Template {
	out := all[Template](t, kTemplates, docstore.Query{})
	slices.SortFunc(out, func(a, b *Template) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	return out
}

func mustTemplate(t tx, id string) *Template {
	x, ok := get[Template](t, kTemplates, id)
	if !ok {
		api.NotFound("template", id)
	}
	return x
}

func allSuppressions(t tx) []*Suppression {
	out := all[Suppression](t, kSuppressions, docstore.Query{})
	slices.SortFunc(out, func(a, b *Suppression) int { return b.CreatedAt.Compare(a.CreatedAt) })
	return out
}

func allChannels(t tx) []*Channel {
	var out []*Channel
	for _, k := range channelKinds {
		if c, ok := get[Channel](t, kChannels, k); ok {
			out = append(out, c)
		}
	}
	return out
}

func mustChannel(t tx, id string) *Channel {
	if !slices.Contains(channelKinds, id) {
		api.NotFound("channel", id)
	}
	c, ok := get[Channel](t, kChannels, id)
	if !ok {
		c = newChannel(id)
	}
	return c
}

// newChannel is a channel nobody has configured yet.
func newChannel(id string) *Channel {
	c := &Channel{ID: id, Status: "not_configured", Config: map[string]string{}, DailyQuota: 1000, RatePerMinute: 60, Currency: "IDR",
		RequiresOptIn: id == "whatsapp", X: channelState{Secrets: map[string]storedSecret{}}}
	c.StatusDetail = "missing: " + strings.Join(missingFields(id, c.Config, c.X.Secrets), ", ")
	return c
}

func getSettings(t tx) *Settings {
	if s, ok := get[Settings](t, kSettings, "policy"); ok {
		return s
	}
	return defaultSettings()
}

func mustBroadcast(t tx, id string) *Broadcast {
	b, ok := get[Broadcast](t, kBroadcasts, id)
	if !ok {
		api.NotFound("broadcast", id)
	}
	return b
}

func allBroadcasts(t tx) []*Broadcast { return all[Broadcast](t, kBroadcasts, docstore.Query{}) }

func putBroadcast(t tx, b *Broadcast) {
	b.Channels, b.Content = nonNil(b.Channels), nonNil(b.Content)
	if b.Variables == nil {
		b.Variables = map[string]string{}
	}
	t.Put(kBroadcasts, b.ID, b)
}

func recipientsOf(t tx, broadcastID string) []*Recipient {
	out := all[Recipient](t, kRecipients, docstore.Query{Where: map[string]string{"broadcast_id": broadcastID}})
	slices.Reverse(out)
	return out
}

func allReplies(t tx) []*Reply { return all[Reply](t, kReplies, docstore.Query{}) }

// Outputs

type contactOut struct {
	Name string `json:"name"`
	*Contact
	OrganisationID   *string `json:"organisation_id"`
	OrganisationName string  `json:"organisation_name"`
}

func (w *world) contactOut(c *Contact) contactOut {
	return contactOut{Name: nameOf("contact", c.ID), Contact: c, OrganisationID: strPtr(c.OrganisationID), OrganisationName: w.orgName(c)}
}

type orgOut struct {
	Name string `json:"name"`
	*Organisation
	ContactCount int `json:"contact_count"`
}

func (w *world) orgOut(o *Organisation) orgOut {
	n := 0
	for _, c := range w.contacts {
		if c.OrganisationID == o.ID {
			n++
		}
	}
	return orgOut{Name: nameOf("contact_organisation", o.ID), Organisation: o, ContactCount: n}
}

type groupOut struct {
	Name string `json:"name"`
	*Group
	Rules       *Rules `json:"rules"`
	MemberCount int    `json:"member_count"`
}

func (w *world) groupOut(g *Group) groupOut {
	var r *Rules
	if g.Rules != nil {
		x := *g.Rules
		x.Regions, x.OrgTypes, x.Organisations, x.Languages, x.Groups, x.HasChannel = nonNil(x.Regions), nonNil(x.OrgTypes), nonNil(x.Organisations), nonNil(x.Languages), nonNil(x.Groups), nonNil(x.HasChannel)
		r = &x
	}
	return groupOut{Name: nameOf("contact_group", g.ID), Group: g, Rules: r, MemberCount: len(w.members(g))}
}

type suppressionOut struct {
	Name string `json:"name"`
	*Suppression
}

func suppressionView(s *Suppression) suppressionOut {
	return suppressionOut{Name: nameOf("suppression", s.ID), Suppression: s}
}

type variantOut struct {
	*Variant
	WASubmittedAt *struct{} `json:"wa_submitted_at,omitempty"`
	WARef         *struct{} `json:"wa_ref,omitempty"`
}

func variantsOut(vs []Variant) []variantOut {
	out := make([]variantOut, len(vs))
	for i := range vs {
		out[i] = variantOut{Variant: &vs[i]}
	}
	return out
}

type templateOut struct {
	Name string `json:"name"`
	*Template
	Variants  []variantOut  `json:"variants"`
	Variables []string      `json:"variables"`
	Versions  []VersionNote `json:"versions"`
}

func templateView(x *Template) templateOut {
	return templateOut{Name: nameOf("message_template", x.ID), Template: x, Variants: variantsOut(x.Variants), Variables: templateVariables(x.Variants, nil),
		Versions: nonNil(x.Versions)}
}

type channelOut struct {
	Name string `json:"name"`
	*Channel
	Sender     string    `json:"sender"`
	SecretsSet []string  `json:"secrets_set"`
	UsedToday  int       `json:"used_today"`
	Provider   string    `json:"provider"`
	X          *struct{} `json:"x,omitempty"`
}

func (s *Service) channelView(c *Channel, now time.Time) channelOut {
	set := []string{}
	for _, f := range channelFields[c.ID] {
		if _, ok := c.X.Secrets[f.key]; ok && f.secret {
			set = append(set, f.key)
		}
	}
	used := 0
	if c.X.UsedDay == localDay(now, quotaZone) {
		used = c.X.Used
	}
	return channelOut{Name: nameOf("broadcast_channel", c.ID), Channel: c, Sender: senderOf(c.ID, c.Config), SecretsSet: set, UsedToday: used,
		Provider: s.provider(c.ID).Name()}
}

// quotaZone is where a channel's day starts, for its daily quota.
const quotaZone = "Asia/Jakarta"

type replyOut struct {
	Name string `json:"name"`
	*Reply
	BroadcastTitle string `json:"broadcast_title"`
	DisplayName    string `json:"display_name"`
}

type recipientOut struct {
	*Recipient
	Events    []Event   `json:"events"`
	CreatedAt *struct{} `json:"created_at,omitempty"`
	X         *struct{} `json:"x,omitempty"`
}

func recipientView(r *Recipient) recipientOut {
	return recipientOut{Recipient: r, Events: nonNil(r.Events)}
}
