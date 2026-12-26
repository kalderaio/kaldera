package broadcast

import (
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

const whatsappLimit = 1024

func (s *Service) templateRoutes(mux *http.ServeMux) {
	const list, update, approve = "broadcast.templates.list", "broadcast.templates.update", "broadcast.templates.approve"
	s.handle(mux, "GET /v1/templates", list, func(c *call) {
		c.read(func(t tx) {
			out := []templateOut{}
			for _, x := range allTemplates(t) {
				out = append(out, templateView(x))
			}
			c.Reply(200, map[string]any{"templates": out})
		})
	})
	s.handle(mux, "POST /v1/templates", update, func(c *call) {
		in := templateInput(c.decode(false))
		x := &Template{ID: api.NewID("tpl"), DisplayName: in.DisplayName, Purpose: in.Purpose, Priority: in.Priority, Status: "draft", Version: 1, Variants: in.Variants,
			Versions: []VersionNote{{Version: 1, At: c.Now, By: c.Actor, Note: in.note}}, UpdatedAt: c.Now, UpdatedBy: c.Actor}
		c.write(func(t tx) { t.Put(kTemplates, x.ID, x) })
		c.Audit("create template", nameOf("message_template", x.ID))
		c.Reply(201, templateView(x))
	})
	s.handle(mux, "GET /v1/templates/{id}", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, templateView(mustTemplate(t, c.Path("id")))) })
	})
	s.handle(mux, "PUT /v1/templates/{id}", update, func(c *call) {
		b := c.decode(false)
		var x *Template
		c.write(func(t tx) {
			x = mustTemplate(t, c.Path("id"))
			in := templateInput(b)
			if x.Status == "in_review" {
				api.Refuse(apierr.BroadcastTemplateWrongState, "the template is in review: wait for the decision before changing it")
			}
			before := map[string]Variant{}
			for _, v := range x.Variants {
				before[v.Language] = v
			}
			for i := range in.Variants {
				v := &in.Variants[i]
				if old, ok := before[v.Language]; ok && old.WhatsAppBody == v.WhatsAppBody {
					v.WhatsAppStatus, v.WhatsAppReason, v.WASubmittedAt, v.WARef = old.WhatsAppStatus, old.WhatsAppReason, old.WASubmittedAt, old.WARef
				}
			}
			x.Variants, x.DisplayName, x.Purpose, x.Priority = in.Variants, in.DisplayName, in.Purpose, in.Priority
			x.Version++
			x.Status, x.Review = "draft", nil
			x.Versions = append(x.Versions, VersionNote{Version: x.Version, At: c.Now, By: c.Actor, Note: in.note})
			x.UpdatedAt, x.UpdatedBy = c.Now, c.Actor
			t.Put(kTemplates, x.ID, x)
		})
		c.Audit("update template", nameOf("message_template", x.ID), "version", x.Version)
		c.Reply(200, templateView(x))
	})
	s.handle(mux, "DELETE /v1/templates/{id}", update, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			mustTemplate(t, id)
			for _, b := range allBroadcasts(t) {
				if b.TemplateID != nil && *b.TemplateID == id && b.Phase != "launched" {
					api.Refuse(apierr.BroadcastTemplateInUse, "an unsent broadcast uses this template")
				}
			}
			t.Del(kTemplates, id)
		})
		c.Audit("delete template", nameOf("message_template", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "POST /v1/templates/{id}/submit", update, func(c *call) {
		var x *Template
		c.write(func(t tx) {
			x = mustTemplate(t, c.Path("id"))
			if x.Status != "draft" && x.Status != "rejected" {
				api.Refuse(apierr.BroadcastTemplateWrongState, "a %s template cannot be sent for review", x.Status)
			}
			x.Status, x.UpdatedAt = "in_review", c.Now
			t.Put(kTemplates, x.ID, x)
		})
		c.Audit("submit template", nameOf("message_template", x.ID))
		c.Reply(200, templateView(x))
	})
	decide := func(decision string) func(c *call) {
		return func(c *call) {
			b := c.decode(true)
			var x *Template
			c.write(func(t tx) {
				x = mustTemplate(t, c.Path("id"))
				if x.Status != "in_review" {
					api.Refuse(apierr.BroadcastTemplateWrongState, "only a template in review can be decided")
				}
				if x.UpdatedBy == c.Actor {
					api.Refuse(apierr.BroadcastTwoPersonRule, "two-person rule: someone other than the last editor must review the template")
				}
				comment := text(b["comment"], "comment", 1000)
				if decision == "rejected" && comment == "" {
					api.Missing("comment", "say why the template is rejected")
				}
				x.Status = decision
				x.Review = &Review{By: c.Actor, At: c.Now, Comment: comment, Decision: decision}
				t.Put(kTemplates, x.ID, x)
			})
			c.Audit(strings.TrimSuffix(decision, "d")+" template", nameOf("message_template", x.ID))
			c.Reply(200, templateView(x))
		}
	}
	s.handle(mux, "POST /v1/templates/{id}/approve", approve, decide("approved"))
	s.handle(mux, "POST /v1/templates/{id}/reject", approve, decide("rejected"))
	s.handle(mux, "POST /v1/templates/{id}/whatsapp-submit", update, func(c *call) {
		lang := oneOf(c.decode(false)["language"], languages, "language", "")
		var x *Template
		var ch *Channel
		check := func(t tx) *Variant {
			x = mustTemplate(t, c.Path("id"))
			var v *Variant
			for i := range x.Variants {
				if x.Variants[i].Language == lang {
					v = &x.Variants[i]
				}
			}
			if v == nil {
				api.NotFound(lang + " variant")
			}
			if v.WhatsAppBody == "" {
				api.BadField("language", "this language has no WhatsApp message")
			}
			if v.WhatsAppStatus == "pending" || v.WhatsAppStatus == "approved" {
				api.Refuse(apierr.BroadcastTemplateWrongState, "the WhatsApp template is already %s", v.WhatsAppStatus)
			}
			return v
		}
		var body string
		c.read(func(t tx) {
			body = check(t).WhatsAppBody
			ch = mustChannel(t, "whatsapp")
		})
		ref := "sim-template"
		if r, ok := s.provider("whatsapp").(TemplateReviewer); ok {
			if _, sim := s.provider("whatsapp").(Simulated); !sim {
				if ch.Status != "connected" {
					api.Refuse(apierr.BroadcastChannelNotConnected, "the whatsapp channel is not connected")
				}
				var err error
				ref, err = r.SubmitTemplate(c.Ctx(), s.creds(ch), waTemplateName(x.ID, lang), lang, body, variablesIn(body))
				if err != nil {
					slog.Warn("broadcast: WhatsApp template submission failed", "template", x.ID, "err", err)
					why := "it could not be reached"
					var se *SendError
					if errors.As(err, &se) {
						why = se.Error()
					}
					api.Refuse(apierr.BroadcastWhatsappRefused, "WhatsApp did not accept the template: %s", why)
				}
			}
		}
		c.write(func(t tx) {
			v := check(t)
			v.WhatsAppStatus, v.WhatsAppReason, v.WASubmittedAt, v.WARef = "pending", "", timePtr(c.Now), ref
			t.Put(kTemplates, x.ID, x)
		})
		c.Audit("submit template to WhatsApp", nameOf("message_template", x.ID), "language", lang)
		c.Reply(200, templateView(x))
	})
}

var waNameRe = regexp.MustCompile(`[^a-z0-9_]`)

// waTemplateName is a template's name at WhatsApp: lower case letters, digits and underscores.
func waTemplateName(id, lang string) string {
	return waNameRe.ReplaceAllString(strings.ToLower(fmt.Sprintf("kal_%s_%s", id, lang)), "_")
}

type templateIn struct {
	DisplayName, Purpose, Priority, note string
	Variants                             []Variant
}

func templateInput(b map[string]any) templateIn {
	return templateIn{DisplayName: required(b["display_name"], "display_name", 120), Purpose: oneOf(b["purpose"], purposes, "purpose", "general"),
		Priority: oneOf(b["priority"], priorities, "priority", "routine"), Variants: variantsInput(b["variants"], true), note: text(b["note"], "note", 200)}
}

// variantsInput reads one message per language; for a template (or non-empty content) each must say something.
func variantsInput(v any, requireOne bool) []Variant {
	items := objList(v, "variants")
	if requireOne && len(items) == 0 {
		api.BadField("variants", "variants must hold at least one language")
	}
	out := make([]Variant, 0, len(items))
	seen := map[string]bool{}
	for i, x := range items {
		f := func(k string) string { return fmt.Sprintf("variants[%d].%s", i, k) }
		v := Variant{Language: oneOf(x["language"], languages, f("language"), ""), EmailSubject: text(x["email_subject"], f("email_subject"), 200),
			EmailBody: text(x["email_body"], f("email_body"), 20000), WhatsAppBody: text(x["whatsapp_body"], f("whatsapp_body"), whatsappLimit),
			SMSBody: text(x["sms_body"], f("sms_body"), 918), TelegramBody: text(x["telegram_body"], f("telegram_body"), 4096),
			WhatsAppStatus: "not_submitted"}
		if seen[v.Language] {
			api.BadField("variants", "each language may appear once")
		}
		seen[v.Language] = true
		if v.EmailBody == "" && v.WhatsAppBody == "" && v.SMSBody == "" && v.TelegramBody == "" {
			api.BadField("variants", "variants[%d] has no message for any channel", i)
		}
		if (v.EmailSubject == "") != (v.EmailBody == "") {
			api.BadField("variants", "variants[%d]: an email needs both a subject and a body", i)
		}
		out = append(out, v)
	}
	return out
}
