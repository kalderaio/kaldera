package broadcast

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr/apierrtest"
)

func (fx *fixture) post(path string, body []byte, contentType string, headers map[string]string) (int, string) {
	fx.t.Helper()
	req, _ := http.NewRequest("POST", fx.srv.URL+path, bytes.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		fx.t.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	apierrtest.Check(fx.t, res, b)
	return res.StatusCode, string(b)
}

// sentEmail sends the staff notice by email through a fake provider and returns the broadcast and its refs.
func sentOn(t *testing.T, fx *fixture, channel string, body map[string]any) (string, *fakeProvider) {
	fx.run(time.Hour, 10*time.Second)
	p := &fakeProvider{}
	fx.svc.Providers = map[string]Provider{channel: p}
	id := fx.create(operatorTok, body)
	fx.must(200, "POST", "/v1/broadcasts/"+id+"/send", operatorTok, nil)
	fx.run(time.Minute, 2*time.Second)
	return id, p
}

func TestSimulatedCallbacks(t *testing.T) {
	fx := newFixture(t)
	b, _ := json.Marshal(map[string]any{"type": "reply", "channel": "sms", "from": "+6281200001001", "text": "STOP"})
	if code, _ := fx.post("/v1/webhooks/simulated", b, "application/json", nil); code != 401 {
		t.Fatalf("unsigned: %d", code)
	}
	if code, _ := fx.post("/v1/webhooks/simulated", b, "application/json", map[string]string{"X-Signature-256": "sha256=" + sha256Hex("wrong", b)}); code != 401 {
		t.Fatalf("badly signed: %d", code)
	}
	if code, out := fx.signed(map[string]any{"type": "reply", "channel": "sms", "from": "+6299999999999", "text": "halo"}); code != 200 || out["matched"] != false {
		t.Fatalf("unknown sender: %d %v", code, out)
	}
	if code, _ := fx.signed(map[string]any{"type": "nonsense"}); code != 400 {
		t.Fatalf("bad type: %d", code)
	}
	id, p := sentOn(t, fx, "email", emailDraft(nil))
	if code, out := fx.signed(map[string]any{"type": "status", "ref": "fake-1", "status": "read"}); code != 200 || out["matched"] != true {
		t.Fatalf("receipt: %d %v", code, out)
	}
	fx.signed(map[string]any{"type": "status", "ref": "fake-2", "status": "failed", "reason": "mailbox_full"})
	fx.signed(map[string]any{"type": "status", "ref": "fake-1", "status": "delivered"}) // late, after read: changes nothing
	got := map[string]map[string]any{}
	for _, r := range fx.recipients(id) {
		got[r["address"].(string)] = r
	}
	first, second := got[p.sent[0].To], got[p.sent[1].To]
	if first["status"] != "read" || second["status"] != "failed" || second["reason"] != "mailbox_full" || second["retryable"] != true {
		t.Fatalf("receipts: %v / %v", first, second)
	}

	fx.svc.Webhooks.Simulated = ""
	if code, _ := fx.signed(map[string]any{"type": "status"}); code != 404 {
		t.Fatalf("off without a secret: %d", code)
	}
}

func TestWhatsAppCallbacks(t *testing.T) {
	fx := newFixture(t)
	fx.svc.Webhooks.WhatsAppAppSecret, fx.svc.Webhooks.WhatsAppVerifyToken = "app-secret", "verify-me"
	res, _ := http.Get(fx.srv.URL + "/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345")
	b, _ := io.ReadAll(res.Body)
	apierrtest.Check(fx.t, res, b)
	if res.StatusCode != 200 || string(b) != "12345" {
		t.Fatalf("handshake: %d %s", res.StatusCode, b)
	}
	if res, _ := http.Get(fx.srv.URL + "/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1"); res.StatusCode != 403 {
		t.Fatalf("bad verify token: %d", res.StatusCode)
	}
	id, p := sentOn(t, fx, "whatsapp", meetingOnWhatsApp(nil))
	ref := "fake-1"
	hook := map[string]any{"entry": []any{map[string]any{"changes": []any{map[string]any{"value": map[string]any{
		"statuses": []any{
			map[string]any{"id": ref, "status": "delivered", "timestamp": "1793595600"},
			map[string]any{"id": "fake-2", "status": "failed", "errors": []any{map[string]any{"code": 131026}}},
		},
		"messages": []any{map[string]any{"from": strings.TrimPrefix(p.sent[0].To, "+"), "text": map[string]any{"body": "OK, diterima"}, "context": map[string]any{"id": ref}}},
	}}}}}}
	body, _ := json.Marshal(hook)
	if code, _ := fx.post("/v1/webhooks/whatsapp", body, "application/json", map[string]string{"X-Hub-Signature-256": "sha256=" + sha256Hex("other", body)}); code != 401 {
		t.Fatalf("bad signature: %d", code)
	}
	if code, _ := fx.post("/v1/webhooks/whatsapp", body, "application/json", map[string]string{"X-Hub-Signature-256": "sha256=" + sha256Hex("app-secret", body)}); code != 200 {
		t.Fatalf("signed: %d", code)
	}
	got := map[string]map[string]any{}
	for _, r := range fx.recipients(id) {
		got[r["address"].(string)] = r
	}
	if got[p.sent[0].To]["status"] != "delivered" || got[p.sent[1].To]["reason"] != "not_on_whatsapp" || got[p.sent[1].To]["retryable"] != false {
		t.Fatalf("statuses: %v", got)
	}
	if b := fx.broadcast(id); num(b["replies"]) != 1 {
		t.Fatalf("the reply is matched to the message: %v", b["replies"])
	}
}

func twilioSign(token, u string, form url.Values) string {
	var keys []string
	for k := range form {
		keys = append(keys, k)
	}
	sortStrings(keys)
	s := u
	for _, k := range keys {
		s += k + form.Get(k)
	}
	m := hmac.New(sha1.New, []byte(token))
	m.Write([]byte(s))
	return base64.StdEncoding.EncodeToString(m.Sum(nil))
}

func sortStrings(xs []string) {
	for i := range xs {
		for j := i + 1; j < len(xs); j++ {
			if xs[j] < xs[i] {
				xs[i], xs[j] = xs[j], xs[i]
			}
		}
	}
}

func TestSMSAndTelegramCallbacks(t *testing.T) {
	fx := newFixture(t)
	sms := map[string]any{"title": "SMS", "channels": []string{"sms"}, "language_mode": "id", "audience": map[string]any{"contacts": []string{"c-1001", "c-1002"}},
		"content": []any{map[string]any{"language": "id", "sms_body": "Halo {{name}}"}}}
	id, p := sentOn(t, fx, "sms", sms)
	if p.sent[0].Body != "Halo Rina Kusumawati" && p.sent[0].Body != "Halo Bambang Hartono" {
		t.Fatalf("rendered: %q", p.sent[0].Body)
	}
	form := url.Values{"MessageSid": {"fake-1"}, "MessageStatus": {"undelivered"}, "ErrorCode": {"30003"}}
	if code, _ := fx.post("/v1/webhooks/sms", []byte(form.Encode()), "application/x-www-form-urlencoded", nil); code != 404 {
		t.Fatalf("off without a public URL: %d", code)
	}
	fx.svc.Webhooks.PublicURL = "https://platform.example.org/api/broadcast"
	full := "https://platform.example.org/api/broadcast/v1/webhooks/sms"
	// The seed's SMS key is a reference to an environment variable.
	t.Setenv("BROADCAST_SMS_API_KEY", "gateway-token")
	if code, _ := fx.post("/v1/webhooks/sms", []byte(form.Encode()), "application/x-www-form-urlencoded", map[string]string{"X-Twilio-Signature": twilioSign("wrong", full, form)}); code != 401 {
		t.Fatalf("bad signature: %d", code)
	}
	code, out := fx.post("/v1/webhooks/sms", []byte(form.Encode()), "application/x-www-form-urlencoded", map[string]string{"X-Twilio-Signature": twilioSign("gateway-token", full, form)})
	if code != 200 || !strings.Contains(out, "<Response>") {
		t.Fatalf("status callback: %d %s", code, out)
	}
	in := url.Values{"From": {p.sent[1].To}, "Body": {"BERHENTI"}, "SmsStatus": {"received"}}
	fx.post("/v1/webhooks/sms", []byte(in.Encode()), "application/x-www-form-urlencoded", map[string]string{"X-Twilio-Signature": twilioSign("gateway-token", full, in)})
	var failed, stopped bool
	for _, r := range fx.recipients(id) {
		if r["address"] == p.sent[0].To && r["status"] == "failed" && r["reason"] == "unreachable" {
			failed = true
		}
	}
	for _, c := range objs(fx.must(200, "GET", "/v1/contacts", operatorTok, nil)["contacts"]) {
		if c["whatsapp"] == p.sent[1].To || (len(objs(c["phones"])) > 0 && objs(c["phones"])[0]["number"] == p.sent[1].To) {
			stopped = c["consent"].(map[string]any)["sms"].(map[string]any)["status"] == "opted_out"
		}
	}
	if !failed || !stopped {
		t.Fatalf("failed %v, stopped %v", failed, stopped)
	}

	// Telegram: the bot's secret token; a message from a chat the contact is known by.
	fx.svc.Webhooks.Telegram = "tg-secret"
	upd, _ := json.Marshal(map[string]any{"message": map[string]any{"text": "STOP", "chat": map[string]any{"id": 777000111}, "from": map[string]any{"username": "rina_kusuma"}}})
	if code, _ := fx.post("/v1/webhooks/telegram", upd, "application/json", map[string]string{"X-Telegram-Bot-Api-Secret-Token": "nope"}); code != 401 {
		t.Fatalf("bad secret: %d", code)
	}
	if code, _ := fx.post("/v1/webhooks/telegram", upd, "application/json", map[string]string{"X-Telegram-Bot-Api-Secret-Token": "tg-secret"}); code != 200 {
		t.Fatalf("telegram: %d", code)
	}
	c := fx.must(200, "GET", "/v1/contacts/c-1001", operatorTok, nil)
	if c["consent"].(map[string]any)["telegram"].(map[string]any)["status"] != "opted_out" {
		t.Fatalf("STOP on Telegram, matched by username: %v", c["consent"])
	}
}
