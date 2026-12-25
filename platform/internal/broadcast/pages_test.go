package broadcast

import (
	"context"
	"testing"
	"time"
)

func (fx *fixture) contactEmail(name string) string {
	fx.t.Helper()
	var out string
	fx.svc.Store.Read(context.Background(), func(t tx) error {
		for _, c := range allContacts(t) {
			if c.DisplayName == name {
				out = emailsOf(c)[0]
			}
		}
		return nil
	})
	return out
}

func TestPagesGoAtOnceToNamedStaff(t *testing.T) {
	fx := newFixture(t)
	fx.clock = time.Date(2026, 11, 2, 15, 0, 0, 0, time.UTC) // 22:00 in Jakarta: quiet hours hold routine broadcasts
	siti := fx.contactEmail("Siti Rahmawati")
	page := map[string]any{"title": "Alarm: ST02 silent", "text": "Every stream of ST02 stopped. Acknowledge in the console.",
		"emails": []string{siti, "nobody@example.org"}, "ref": "//alarms.openkaldera.org/alarms/al-1"}

	fx.refused(403, "forbidden", "POST", "/v1/pages", analystTok, page)
	fx.refused(422, "emails must name 1 to 20 people", "POST", "/v1/pages", operatorTok, map[string]any{"title": "x", "text": "y"})
	fx.refused(422, "channels must be one of", "POST", "/v1/pages", operatorTok, map[string]any{"title": "x", "text": "y", "emails": []string{siti}, "channels": []string{"whatsapp"}})
	fx.refused(422, "no contact has any of these emails", "POST", "/v1/pages", operatorTok, map[string]any{"title": "x", "text": "y", "emails": []string{"nobody@example.org"}})

	b := fx.must(201, "POST", "/v1/pages", operatorTok, page)
	p := b["page"].(map[string]any)
	if b["status"] != "sending" || b["held_until"] != nil || b["review"] != nil || p["ref"] != page["ref"] {
		t.Fatalf("a page is sent at once, unreviewed, at any hour: %v", b)
	}
	if u := p["unmatched"].([]any); len(u) != 1 || u[0] != "nobody@example.org" {
		t.Fatalf("unmatched: %v", p["unmatched"])
	}
	if a := b["audience"].(map[string]any); len(a["contacts"].([]any)) != 1 || len(a["groups"].([]any)) != 0 {
		t.Fatalf("audience: %v", a)
	}
	id := b["id"].(string)
	fx.run(time.Minute, 5*time.Second)
	if got := num(fx.broadcast(id)["totals"].(map[string]any)["sent"]); got != 2 {
		t.Fatalf("email and SMS leave during quiet hours: %d", got)
	}
	fx.refused(409, "cannot be changed", "PUT", "/v1/broadcasts/"+id, operatorTok, emailDraft(nil))
}
