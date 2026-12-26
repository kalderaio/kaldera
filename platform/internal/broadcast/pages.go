package broadcast

import (
	"net/http"
	"slices"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

var pageChannels = []string{"email", "sms", "telegram"}

// pageRoutes: an internal page is a short message to named staff, sent at once. It needs no approval and ignores
// quiet hours, so it reaches only contacts named by email: never groups or organisations, and never WhatsApp,
// whose messages need an approved template.
func (s *Service) pageRoutes(mux *http.ServeMux) {
	s.handle(mux, "POST /v1/pages", "broadcast.pages.send", func(c *call) {
		body := c.decode(false)
		title := required(body["title"], "title", 200)
		msg := required(body["text"], "text", 1000)
		ref := text(body["ref"], "ref", 300)
		var emails []string
		for _, e := range strList(body["emails"], "emails") {
			emails = append(emails, strings.ToLower(strings.TrimSpace(e)))
		}
		emails = uniq(emails)
		if len(emails) == 0 || len(emails) > 20 {
			api.BadField("emails", "emails must name 1 to 20 people")
		}
		channels := []string{"email", "sms"}
		if body["channels"] != nil {
			channels = []string{}
			for _, ch := range strList(body["channels"], "channels") {
				channels = append(channels, oneOf(ch, pageChannels, "channels", ""))
			}
			channels = uniq(channels)
		}
		if len(channels) == 0 {
			api.BadField("channels", "channels must name at least one of %s", strings.Join(pageChannels, ", "))
		}
		var b *Broadcast
		c.write(func(t tx) {
			byEmail := map[string]string{}
			for _, ct := range allContacts(t) {
				for _, e := range emailsOf(ct) {
					if _, ok := byEmail[e]; !ok {
						byEmail[e] = ct.ID
					}
				}
			}
			ids, unmatched := []string{}, []string{}
			for _, e := range emails {
				if id, ok := byEmail[e]; ok && !slices.Contains(ids, id) {
					ids = append(ids, id)
				} else if !ok {
					unmatched = append(unmatched, e)
				}
			}
			if len(ids) == 0 {
				api.Refuse(apierr.BroadcastNoMatchingContact, "no contact has any of these emails")
			}
			v := Variant{Language: "en", EmailSubject: title, EmailBody: msg, SMSBody: title + ": " + msg, TelegramBody: title + "\n" + msg}
			b = &Broadcast{ID: api.NewID("pg"), Title: title, Priority: "routine", Channels: channels, LanguageMode: "en", Content: []Variant{v},
				Audience: Audience{Groups: []string{}, Organisations: []string{}, Contacts: ids, Exclude: []string{}}, Variables: map[string]string{},
				Timezone: getSettings(t).DefaultTimezone, Phase: "draft", CreatedAt: c.Now, CreatedBy: c.Actor, UpdatedAt: c.Now,
				Page: &Page{Ref: ref, Unmatched: unmatched}}
			s.requireSendable(t, b, c.Now)
			s.launch(t, b, c.Now, c.Now, c.Actor)
		})
		c.Audit("send page", nameOf("broadcast", b.ID), "ref", ref, "recipients", b.X.Unsettled)
		c.After(s.wake)
		c.Reply(201, broadcastView(b, c.Now))
	})
}
