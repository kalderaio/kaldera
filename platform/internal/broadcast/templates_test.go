package broadcast

import (
	"context"
	"strings"
	"testing"
	"time"
)

func variant(lang, wa string) map[string]any {
	return map[string]any{"language": lang, "email_subject": "Subject {{area}}", "email_body": "Body {{name}} {{area}}", "whatsapp_body": wa, "sms_body": "SMS {{area}}"}
}

func TestTemplateVersionsAndTwoPersonReview(t *testing.T) {
	fx := newFixture(t)
	fx.refused(400, "variants must hold at least one language", "POST", "/v1/templates", operatorTok, map[string]any{"display_name": "x", "variants": []any{}})
	fx.refused(400, "each language may appear once", "POST", "/v1/templates", operatorTok, map[string]any{"display_name": "x", "variants": []any{variant("id", ""), variant("id", "")}})
	fx.refused(400, "an email needs both a subject and a body", "POST", "/v1/templates", operatorTok, map[string]any{"display_name": "x", "variants": []any{map[string]any{"language": "id", "email_subject": "s", "sms_body": "x"}}})
	fx.refused(400, "has no message for any channel", "POST", "/v1/templates", operatorTok, map[string]any{"display_name": "x", "variants": []any{map[string]any{"language": "en"}}})
	fx.refused(400, "whatsapp_body is longer than 1024", "POST", "/v1/templates", operatorTok, map[string]any{"display_name": "x", "variants": []any{variant("en", strings.Repeat("a", 1025))}})
	fx.refused(403, "forbidden", "POST", "/v1/templates", analystTok, map[string]any{"display_name": "x", "variants": []any{variant("id", "")}})

	x := fx.must(201, "POST", "/v1/templates", reviewerTok, map[string]any{"display_name": "Ash", "purpose": "ashfall", "priority": "advisory",
		"variants": []any{variant("id", "Abu di {{area}}"), variant("en", "Ash in {{area}}")}, "note": "first"})
	id := x["id"].(string)
	if x["status"] != "draft" || num(x["version"]) != 1 || strings.Join(strs(x["variables"]), ",") != "name,area" || x["updated_by"] != reviewer {
		t.Fatalf("template: %v", x)
	}
	fx.refused(409, "only a template in review can be decided", "POST", "/v1/templates/"+id+"/approve", adminTok, nil)
	fx.must(200, "POST", "/v1/templates/"+id+"/submit", reviewerTok, nil)
	fx.refused(409, "a in_review template cannot be sent for review", "POST", "/v1/templates/"+id+"/submit", reviewerTok, nil)
	fx.refused(409, "the template is in review", "PUT", "/v1/templates/"+id, reviewerTok, map[string]any{"display_name": "Ash", "variants": []any{variant("id", "x")}})
	fx.refused(403, "two-person rule", "POST", "/v1/templates/"+id+"/approve", reviewerTok, nil)
	fx.refused(403, "forbidden", "POST", "/v1/templates/"+id+"/approve", operatorTok, nil)
	fx.refused(400, "say why the template is rejected", "POST", "/v1/templates/"+id+"/reject", adminTok, map[string]any{"comment": " "})
	r := fx.must(200, "POST", "/v1/templates/"+id+"/reject", adminTok, map[string]any{"comment": "Say which villages."})
	if r["status"] != "rejected" || r["review"].(map[string]any)["by"] != admin {
		t.Fatalf("rejected: %v", r)
	}

	// Approve the Indonesian WhatsApp text, then change only the English one: Indonesian keeps its approval.
	fx.must(200, "POST", "/v1/templates/"+id+"/whatsapp-submit", reviewerTok, map[string]any{"language": "id"})
	fx.refused(409, "already pending", "POST", "/v1/templates/"+id+"/whatsapp-submit", reviewerTok, map[string]any{"language": "id"})
	fx.advance(21 * time.Second)
	if err := fx.svc.ReviewTemplates(context.Background()); err != nil {
		t.Fatal(err)
	}
	up := fx.must(200, "PUT", "/v1/templates/"+id, operatorTok, map[string]any{"display_name": "Ash fall", "priority": "advisory",
		"variants": []any{variant("id", "Abu di {{area}}"), variant("en", "Ash falls in {{area}}")}, "note": "clearer English"})
	vs := objs(up["variants"])
	if num(up["version"]) != 2 || up["status"] != "draft" || up["review"] != nil || vs[0]["whatsapp_approval"] != "approved" || vs[1]["whatsapp_approval"] != "not_submitted" {
		t.Fatalf("new version: %v", up)
	}
	if _, leaked := vs[0]["wa_submitted_at"]; leaked {
		t.Fatal("internal fields are not shown")
	}
	versions := objs(up["versions"])
	if len(versions) != 2 || versions[1]["note"] != "clearer English" || versions[1]["by"] != operator {
		t.Fatalf("versions: %v", versions)
	}
	fx.must(200, "POST", "/v1/templates/"+id+"/submit", operatorTok, nil)
	ok := fx.must(200, "POST", "/v1/templates/"+id+"/approve", reviewerTok, map[string]any{"comment": "fine"})
	if ok["status"] != "approved" {
		t.Fatal(ok)
	}
}

func TestWhatsAppSubmission(t *testing.T) {
	fx := newFixture(t)
	x := fx.must(201, "POST", "/v1/templates", operatorTok, map[string]any{"display_name": "Promo", "variants": []any{variant("id", "Diskon besar di {{area}}"), map[string]any{"language": "en", "sms_body": "x"}}})
	id := x["id"].(string)
	fx.refused(400, "this language has no WhatsApp message", "POST", "/v1/templates/"+id+"/whatsapp-submit", operatorTok, map[string]any{"language": "en"})
	fx.refused(400, "language must be one of", "POST", "/v1/templates/"+id+"/whatsapp-submit", operatorTok, map[string]any{"language": "fr"})
	fx.refused(404, "template tpl-x not found", "POST", "/v1/templates/tpl-x/whatsapp-submit", operatorTok, map[string]any{"language": "id"})
	p := fx.must(200, "POST", "/v1/templates/"+id+"/whatsapp-submit", operatorTok, map[string]any{"language": "id"})
	if objs(p["variants"])[0]["whatsapp_approval"] != "pending" {
		t.Fatal(p)
	}
	fx.advance(10 * time.Second)
	fx.svc.ReviewTemplates(context.Background())
	if v := objs(fx.must(200, "GET", "/v1/templates/"+id, operatorTok, nil)["variants"])[0]; v["whatsapp_approval"] != "pending" {
		t.Fatal("WhatsApp takes its time")
	}
	fx.advance(15 * time.Second)
	fx.svc.ReviewTemplates(context.Background())
	v := objs(fx.must(200, "GET", "/v1/templates/"+id, operatorTok, nil)["variants"])[0]
	if v["whatsapp_approval"] != "rejected" || v["whatsapp_reason"] != "promotional" {
		t.Fatalf("a promotional text is refused: %v", v)
	}
	// Rejected may be submitted again once changed (or as is).
	fx.must(200, "POST", "/v1/templates/"+id+"/whatsapp-submit", operatorTok, map[string]any{"language": "id"})
}

func TestTemplateDeleteKeepsWhatUnsentBroadcastsUse(t *testing.T) {
	fx := newFixture(t)
	fx.refused(409, "an unsent broadcast uses this template", "DELETE", "/v1/templates/tpl-monthly", operatorTok, nil)
	fx.must(204, "DELETE", "/v1/templates/tpl-evac", operatorTok, nil)
	fx.refused(404, "not found", "GET", "/v1/templates/tpl-evac", operatorTok, nil)
}
