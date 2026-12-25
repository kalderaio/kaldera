package broadcast

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func telegramUpdate(secrets map[string]string) map[string]any {
	return map[string]any{"config": map[string]string{"bot_username": "@sample_alerts_bot"}, "secrets": secrets, "daily_quota": 500, "rate_per_minute": 30}
}

func TestChannelSecretsAreWriteOnly(t *testing.T) {
	fx := newFixture(t)
	fx.refused(403, "forbidden", "PUT", "/v1/channels/telegram", operatorTok, telegramUpdate(nil))
	fx.refused(404, "channel fax not found", "PUT", "/v1/channels/fax", adminTok, telegramUpdate(nil))
	c := fx.must(200, "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(nil))
	if c["status"] != "not_configured" || c["status_detail"] != "missing: bot_token" || c["provider"] != "simulated" {
		t.Fatalf("without its token: %v", c)
	}
	const token = "123456:AAE-very-secret-token"
	c = fx.must(200, "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(map[string]string{"bot_token": token}))
	if c["status"] != "connected" || strings.Join(strs(c["secrets_set"]), ",") != "bot_token" || c["sender"] != "@sample_alerts_bot" {
		t.Fatalf("connected: %v", c)
	}
	raw, _ := json.Marshal(fx.must(200, "GET", "/v1/channels", operatorTok, nil))
	if strings.Contains(string(raw), token) || strings.Contains(string(raw), "sealed") {
		t.Fatal("a secret is never returned")
	}
	// Stored sealed, and it opens to the value written.
	var ch *Channel
	fx.svc.Store.Read(context.Background(), func(t tx) error { ch = mustChannel(t, "telegram"); return nil })
	stored, _ := json.Marshal(ch)
	if strings.Contains(string(stored), token) {
		t.Fatal("a secret is stored encrypted")
	}
	if got, err := fx.svc.creds(ch).Secret("bot_token"); err != nil || got != token {
		t.Fatalf("sealed secret opens to %q, %v", got, err)
	}
	// Leaving it empty keeps it; a reference replaces it.
	c = fx.must(200, "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(map[string]string{"bot_token": ""}))
	if c["status"] != "connected" {
		t.Fatal("an empty secret keeps the stored one")
	}
	fx.refused(422, "must name a variable starting BROADCAST_", "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(map[string]string{"bot_token": "ref:env:HOME"}))
	fx.refused(422, "must name a file in the secrets directory", "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(map[string]string{"bot_token": "ref:file:../../etc/passwd"}))
	fx.must(200, "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(map[string]string{"bot_token": "ref:file:telegram-bot-token"}))
	os.WriteFile(filepath.Join(fx.svc.Resolver.Dir, "telegram-bot-token"), []byte("from-the-secret-store\n"), 0o600)
	fx.svc.Store.Read(context.Background(), func(t tx) error { ch = mustChannel(t, "telegram"); return nil })
	if got, _ := fx.svc.creds(ch).Secret("bot_token"); got != "from-the-secret-store" {
		t.Fatalf("referenced secret: %q", got)
	}

	// Without a key, only references are accepted.
	fx.svc.Sealer = nil
	fx.refused(422, "give a reference", "PUT", "/v1/channels/telegram", adminTok, telegramUpdate(map[string]string{"bot_token": "plain"}))
}

func TestChannelRules(t *testing.T) {
	fx := newFixture(t)
	wa := map[string]any{"config": map[string]string{"phone_number": "0812 0000 0999", "display_name": "Obs", "phone_number_id": "1", "business_account_id": "2"},
		"daily_quota": 10, "rate_per_minute": 20, "requires_opt_in": false}
	fx.refused(422, "WhatsApp always requires an opt-in", "PUT", "/v1/channels/whatsapp", adminTok, wa)
	wa["requires_opt_in"] = true
	wa["daily_quota"] = -1
	fx.refused(422, "daily_quota must be a whole number from 0 to 1000000", "PUT", "/v1/channels/whatsapp", adminTok, wa)
	wa["daily_quota"], wa["rate_per_minute"] = 10, 0
	fx.refused(422, "rate_per_minute must be from 1 to 6000", "PUT", "/v1/channels/whatsapp", adminTok, wa)
	wa["rate_per_minute"] = 20
	c := fx.must(200, "PUT", "/v1/channels/whatsapp", adminTok, wa)
	if c["config"].(map[string]any)["phone_number"] != "+6281200000999" || c["status"] != "connected" {
		t.Fatalf("whatsapp: %v", c)
	}
	email := map[string]any{"config": map[string]string{"from_address": "not-an-email"}, "daily_quota": 10, "rate_per_minute": 20}
	fx.refused(422, "config.from_address is not a valid email", "PUT", "/v1/channels/email", adminTok, email)

	fx.refused(422, "to is not a valid sms address", "POST", "/v1/channels/sms/test", adminTok, map[string]any{"to": "nope"})
	fx.refused(409, "the telegram channel is not connected", "POST", "/v1/channels/telegram/test", adminTok, map[string]any{"to": "@someone_here"})
	res := fx.must(200, "POST", "/v1/channels/sms/test", adminTok, map[string]any{"to": "0812-0000-1006"})
	if res["ok"] != true || !strings.Contains(res["detail"].(string), "simulated") {
		t.Fatalf("test: %v", res)
	}
	for _, ch := range objs(fx.must(200, "GET", "/v1/channels", operatorTok, nil)["channels"]) {
		if ch["id"] == "sms" && ch["last_test"].(map[string]any)["to"] != "+6281200001006" {
			t.Fatalf("last test: %v", ch["last_test"])
		}
	}
}

func TestSettings(t *testing.T) {
	fx := newFixture(t)
	s := fx.must(200, "GET", "/v1/settings", operatorTok, nil)
	s["stop_keywords"] = []string{}
	fx.refused(422, "stop_keywords needs at least one word", "PUT", "/v1/settings", adminTok, s)
	s["stop_keywords"] = []string{" stop ", "Berhenti", "STOP"}
	s["retention_days"] = 10
	fx.refused(422, "retention_days must be between 30 and 3650", "PUT", "/v1/settings", adminTok, s)
	s["retention_days"] = 90
	s["quiet_hours"] = map[string]any{"enabled": true, "start": "25:00", "end": "06:00", "timezone": "Asia/Jakarta"}
	fx.refused(422, "quiet_hours.start must be HH:MM", "PUT", "/v1/settings", adminTok, s)
	s["quiet_hours"] = map[string]any{"enabled": true, "start": "22:00", "end": "05:30", "timezone": "Asia/Makassar"}
	fx.refused(403, "forbidden", "PUT", "/v1/settings", operatorTok, s)
	out := fx.must(200, "PUT", "/v1/settings", adminTok, s)
	if strings.Join(strs(out["stop_keywords"]), ",") != "STOP,BERHENTI" || num(out["retention_days"]) != 90 {
		t.Fatalf("settings: %v", out)
	}
}
