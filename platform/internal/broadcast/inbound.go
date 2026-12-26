package broadcast

import (
	"crypto/hmac"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// WebhookSecrets verify the providers' callbacks (delivery receipts and replies). An empty secret turns its
// endpoint off.
type WebhookSecrets struct {
	// Simulated signs test callbacks: X-Signature-256: sha256=<hex HMAC-SHA256 of the body>.
	Simulated string
	// WhatsAppAppSecret is the Meta app secret (X-Hub-Signature-256); WhatsAppVerifyToken answers its subscription
	// handshake.
	WhatsAppAppSecret   string
	WhatsAppVerifyToken string
	// Telegram is the secret_token given to setWebhook (X-Telegram-Bot-Api-Secret-Token).
	Telegram string
	// PublicURL is this service's address as the providers call it (for the SMS gateway's URL signature), such as
	// https://platform.example.org/api/broadcast.
	PublicURL string
}

type inbound struct {
	channel, from, text, ref string
	at                       time.Time
}

// questionWords open a question or a request for information, in Indonesian and English.
var questionWords = []string{"APAKAH", "BAGAIMANA", "KAPAN", "DIMANA", "MANA", "BERAPA", "MOHON", "BISAKAH", "TOLONG", "WHAT", "WHEN", "WHERE", "HOW", "IS", "ARE", "CAN", "COULD", "PLEASE"}

var stripPunct = regexp.MustCompile(`[^\p{L}\p{N}]+`)

func words(s string) []string {
	return strings.Fields(strings.ToUpper(stripPunct.ReplaceAllString(s, " ")))
}

// classify: a message that is a stop keyword opts out; a question asks; one carrying an acknowledgement keyword
// acknowledges; START or MULAI opts back in.
func classify(text string, st *Settings) string {
	ws := words(text)
	whole := strings.Join(ws, " ")
	switch {
	case slices.Contains(st.StopKeywords, whole):
		return "stop"
	case whole == "START" || whole == "MULAI":
		return "start"
	case strings.Contains(text, "?") || (len(ws) > 1 && slices.Contains(questionWords, ws[0])):
		return "question"
	case slices.ContainsFunc(ws, func(w string) bool { return slices.Contains(st.AckKeywords, w) }):
		return "ack"
	}
	return "other"
}

// receive records a reply. A stop keyword opts the contact out of that channel at once (whatever the broadcast's
// priority); an acknowledgement marks the recipient acknowledged when the broadcast asked for one.
func (s *Service) receive(p *pass, in inbound, rec *Recipient) bool {
	t := p.t
	if rec == nil && in.ref != "" {
		if rs := all[Recipient](t, kRecipients, docstore.Query{Where: map[string]string{"ref": in.ref}, Limit: 1}); len(rs) > 0 {
			rec = rs[0]
		}
	}
	if rec == nil {
		if rs := all[Recipient](t, kRecipients, docstore.Query{Where: map[string]string{"addr": addrKey(in.channel, in.from)}, Limit: 1}); len(rs) > 0 {
			rec = rs[0]
		}
	}
	var contact *Contact
	if rec != nil {
		contact, _ = get[Contact](t, kContacts, rec.ContactID)
	}
	if contact == nil {
		want := normaliseAddress(in.channel, in.from)
		for _, c := range allContacts(t) {
			if a := addressFor(c, in.channel); a != "" && normaliseAddress(in.channel, a) == want {
				contact = c
				break
			}
		}
	}
	if contact == nil {
		slog.Info("broadcast: reply from an unknown address ignored", "channel", in.channel)
		return false
	}
	kind := classify(in.text, p.settings)
	reply := &Reply{ID: api.NewID("rp"), ContactID: contact.ID, Channel: in.channel, Text: in.text, Kind: kind, ReceivedAt: in.at}
	if kind == "start" {
		reply.Kind = "other"
	}
	var b *Broadcast
	if rec != nil {
		reply.BroadcastID = rec.BroadcastID
		b = p.broadcast(rec.BroadcastID)
	}
	if kind == "ack" {
		reply.Handled = true
	}
	ch := in.channel
	switch kind {
	case "stop", "start":
		status, source := "opted_out", "keyword_stop"
		if kind == "start" {
			status, source = "opted_in", "keyword_start"
		}
		contact.Consent[in.channel] = Consent{Status: status, At: in.at, Source: source}
		putContact(t, contact)
		h := History{ID: api.NewID("h"), ContactID: contact.ID, At: in.at, Kind: "consent", Fields: []string{}, Channel: &ch, Status: status, Source: source}
		t.Put(kHistory, h.ID, &h)
		slog.Info("broadcast: consent by keyword", "audit", true, "name", nameOf("contact", contact.ID), "channel", in.channel, "status", status)
	case "ack":
		if rec != nil && b != nil && b.RequestAck && rec.AcknowledgedAt == nil {
			rec.AcknowledgedAt = timePtr(in.at)
			rec.Events = append(rec.Events, Event{At: in.at, Status: "acknowledged"})
			b.X.Acked++
			t.Put(kRecipients, rec.ID, rec)
		}
	}
	if b != nil {
		b.X.Replies++
	}
	t.Put(kReplies, reply.ID, reply)
	return true
}

// receipt applies a provider's delivery receipt to the message it names.
func (s *Service) receipt(p *pass, ref, status, reason string, at time.Time) bool {
	rs := all[Recipient](p.t, kRecipients, docstore.Query{Where: map[string]string{"ref": ref}, Limit: 1})
	if len(rs) == 0 {
		return false
	}
	r := rs[0]
	b := p.broadcast(r.BroadcastID)
	if b == nil {
		return false
	}
	if setStatus(p.t, b, r, status, reason, at, "") && status == "failed" {
		s.fallback(p, b, r, at)
	}
	if len(r.X.Sim) == 0 && r.Status != "sent" {
		r.X.State = stDone
	}
	p.t.Put(kRecipients, r.ID, r)
	return true
}

// inboundPass runs fn in a write transaction with the bookkeeping of a dispatcher pass.
func (c *call) inboundPass(fn func(p *pass)) {
	c.write(func(t tx) {
		p := newPass(t, c.Now)
		fn(p)
		p.save()
	})
}

func (s *Service) webhookRoutes(mux *http.ServeMux) {
	s.public(mux, "POST /v1/webhooks/simulated", func(c *call) {
		body := c.Body()
		secret := s.Webhooks.Simulated
		if secret == "" {
			api.Refuse(apierr.BroadcastCallbacksDisabled, "simulated callbacks are not enabled")
		}
		if !validHMAC(sha256Hex(secret, body), strings.TrimPrefix(c.R.Header.Get("X-Signature-256"), "sha256=")) {
			api.Refuse(apierr.BroadcastBadSignature, "bad signature")
		}
		var in struct {
			Type, Channel, From, Text, Ref, Status, Reason string
		}
		if err := json.Unmarshal(body, &in); err != nil {
			api.Refuse(apierr.InvalidBody, "a JSON object is required")
		}
		ok := false
		switch in.Type {
		case "reply":
			oneOf(in.Channel, channelKinds, "channel", "")
			if strings.TrimSpace(in.Text) == "" || in.From == "" {
				api.Bad("a reply needs from and text")
			}
			c.inboundPass(func(p *pass) {
				ok = s.receive(p, inbound{channel: in.Channel, from: in.From, text: in.Text, ref: in.Ref, at: c.Now}, nil)
			})
		case "status":
			oneOf(in.Status, []string{"sent", "delivered", "read", "failed"}, "status", "")
			c.inboundPass(func(p *pass) { ok = s.receipt(p, in.Ref, in.Status, in.Reason, c.Now) })
		default:
			api.BadField("type", "type must be reply or status")
		}
		c.Reply(200, map[string]bool{"matched": ok})
	})

	s.public(mux, "GET /v1/webhooks/whatsapp", func(c *call) {
		q := c.R.URL.Query()
		want := s.Webhooks.WhatsAppVerifyToken
		if want == "" || q.Get("hub.mode") != "subscribe" || subtle.ConstantTimeCompare([]byte(q.Get("hub.verify_token")), []byte(want)) != 1 {
			api.Refuse(apierr.BroadcastVerificationFailed, "verification failed")
		}
		c.W.Header().Set("Content-Type", "text/plain")
		_, _ = c.W.Write([]byte(q.Get("hub.challenge")))
	})
	s.public(mux, "POST /v1/webhooks/whatsapp", func(c *call) {
		body := c.Body()
		if s.Webhooks.WhatsAppAppSecret == "" {
			api.Refuse(apierr.BroadcastCallbacksDisabled, "WhatsApp callbacks are not enabled")
		}
		if !validHMAC(sha256Hex(s.Webhooks.WhatsAppAppSecret, body), strings.TrimPrefix(c.R.Header.Get("X-Hub-Signature-256"), "sha256=")) {
			api.Refuse(apierr.BroadcastBadSignature, "bad signature")
		}
		var hook waWebhook
		if err := json.Unmarshal(body, &hook); err != nil {
			api.Refuse(apierr.InvalidBody, "a JSON object is required")
		}
		c.inboundPass(func(p *pass) {
			for _, e := range hook.Entry {
				for _, ch := range e.Changes {
					for _, st := range ch.Value.Statuses {
						reason := ""
						if st.Status == "failed" {
							reason = "undeliverable"
							if len(st.Errors) > 0 {
								reason = waReason(st.Errors[0].Code)
							}
						}
						if slices.Contains([]string{"sent", "delivered", "read", "failed"}, st.Status) {
							s.receipt(p, st.ID, st.Status, reason, unixOr(st.Timestamp, c.Now))
						}
					}
					for _, m := range ch.Value.Messages {
						text := m.Text.Body
						if text == "" {
							text = m.Button.Text
						}
						if text != "" {
							s.receive(p, inbound{channel: "whatsapp", from: "+" + strings.TrimPrefix(m.From, "+"), text: text, ref: m.Context.ID, at: unixOr(m.Timestamp, c.Now)}, nil)
						}
					}
				}
			}
		})
		c.Reply(200, map[string]bool{"ok": true})
	})

	s.public(mux, "POST /v1/webhooks/sms", func(c *call) {
		body := c.Body()
		form, err := url.ParseQuery(string(body))
		if err != nil {
			api.Refuse(apierr.InvalidBody, "a form is required")
		}
		var ch *Channel
		c.read(func(t tx) { ch = mustChannel(t, "sms") })
		token, err := s.creds(ch).Secret("api_key")
		if err != nil || s.Webhooks.PublicURL == "" {
			api.Refuse(apierr.BroadcastCallbacksDisabled, "SMS callbacks are not enabled")
		}
		if !validTwilio(token, strings.TrimRight(s.Webhooks.PublicURL, "/")+"/v1/webhooks/sms", form, c.R.Header.Get("X-Twilio-Signature")) {
			api.Refuse(apierr.BroadcastBadSignature, "bad signature")
		}
		c.inboundPass(func(p *pass) {
			if st := form.Get("MessageStatus"); st != "" {
				status := map[string]string{"sent": "sent", "delivered": "delivered", "read": "read", "undelivered": "failed", "failed": "failed"}[st]
				if status != "" {
					s.receipt(p, form.Get("MessageSid"), status, smsReason(form.Get("ErrorCode")), c.Now)
				}
				return
			}
			if text := form.Get("Body"); text != "" {
				s.receive(p, inbound{channel: "sms", from: form.Get("From"), text: text, at: c.Now}, nil)
			}
		})
		c.W.Header().Set("Content-Type", "text/xml")
		c.W.WriteHeader(200)
		_, _ = c.W.Write([]byte("<Response></Response>"))
	})

	s.public(mux, "POST /v1/webhooks/telegram", func(c *call) {
		body := c.Body()
		want := s.Webhooks.Telegram
		if want == "" {
			api.Refuse(apierr.BroadcastCallbacksDisabled, "Telegram callbacks are not enabled")
		}
		if subtle.ConstantTimeCompare([]byte(c.R.Header.Get("X-Telegram-Bot-Api-Secret-Token")), []byte(want)) != 1 {
			api.Refuse(apierr.BroadcastBadSignature, "bad secret")
		}
		var u struct {
			Message struct {
				Text string `json:"text"`
				Date int64  `json:"date"`
				Chat struct {
					ID int64 `json:"id"`
				} `json:"chat"`
				From struct {
					Username string `json:"username"`
				} `json:"from"`
			} `json:"message"`
		}
		if err := json.Unmarshal(body, &u); err != nil {
			api.Refuse(apierr.InvalidBody, "a JSON object is required")
		}
		if u.Message.Text != "" {
			c.inboundPass(func(p *pass) {
				at := unixOr(strconv.FormatInt(u.Message.Date, 10), c.Now)
				if !s.receive(p, inbound{channel: "telegram", from: strconv.FormatInt(u.Message.Chat.ID, 10), text: u.Message.Text, at: at}, nil) && u.Message.From.Username != "" {
					s.receive(p, inbound{channel: "telegram", from: "@" + u.Message.From.Username, text: u.Message.Text, at: at}, nil)
				}
			})
		}
		c.Reply(200, map[string]bool{"ok": true})
	})
}

type waWebhook struct {
	Entry []struct {
		Changes []struct {
			Value struct {
				Statuses []struct {
					ID        string `json:"id"`
					Status    string `json:"status"`
					Timestamp string `json:"timestamp"`
					Errors    []struct {
						Code int `json:"code"`
					} `json:"errors"`
				} `json:"statuses"`
				Messages []struct {
					From      string `json:"from"`
					Timestamp string `json:"timestamp"`
					Text      struct {
						Body string `json:"body"`
					} `json:"text"`
					Button struct {
						Text string `json:"text"`
					} `json:"button"`
					Context struct {
						ID string `json:"id"`
					} `json:"context"`
				} `json:"messages"`
			} `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

func waReason(code int) string {
	switch code {
	case 131026:
		return "not_on_whatsapp"
	case 130429, 131048, 131056:
		return "rate_limited"
	case 190, 0, 131005:
		return "provider_auth"
	}
	return "undeliverable"
}

func smsReason(code string) string {
	switch code {
	case "":
		return "unreachable"
	case "30005", "30006", "21211", "21614":
		return "invalid_number"
	case "30007", "21610":
		return "carrier_rejected"
	case "20003":
		return "provider_auth"
	}
	return "unreachable"
}

func unixOr(ts string, def time.Time) time.Time {
	if n, err := strconv.ParseInt(ts, 10, 64); err == nil && n > 0 {
		return time.Unix(n, 0).UTC()
	}
	return def
}

func sha256Hex(secret string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}

func validHMAC(want, got string) bool {
	return got != "" && hmac.Equal([]byte(want), []byte(strings.ToLower(got)))
}

// validTwilio checks a Twilio-style signature: base64 HMAC-SHA1 of the URL followed by each form field's name and
// value, sorted by name.
func validTwilio(token, fullURL string, form url.Values, got string) bool {
	keys := make([]string, 0, len(form))
	for k := range form {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	b.WriteString(fullURL)
	for _, k := range keys {
		for _, v := range form[k] {
			b.WriteString(k + v)
		}
	}
	m := hmac.New(sha1.New, []byte(token))
	m.Write([]byte(b.String()))
	want := base64.StdEncoding.EncodeToString(m.Sum(nil))
	return got != "" && hmac.Equal([]byte(want), []byte(got))
}
