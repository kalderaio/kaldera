package broadcast

import (
	"context"
	"log/slog"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

func (s *Service) channelRoutes(mux *http.ServeMux) {
	const list, update = "broadcast.channels.list", "broadcast.channels.update"
	s.handle(mux, "GET /v1/channels", list, func(c *call) {
		c.read(func(t tx) {
			out := []channelOut{}
			for _, k := range channelKinds {
				out = append(out, s.channelView(mustChannel(t, k), c.Now))
			}
			c.Reply(200, map[string]any{"channels": out})
		})
	})
	s.handle(mux, "PUT /v1/channels/{id}", update, func(c *call) {
		b := c.decode(false)
		var out channelOut
		var changed []string
		c.write(func(t tx) {
			ch := mustChannel(t, c.Path("id"))
			config := map[string]string{}
			secrets := map[string]storedSecret{}
			for k, v := range ch.X.Secrets {
				secrets[k] = v
			}
			cfgIn, _ := b["config"].(map[string]any)
			secIn, _ := b["secrets"].(map[string]any)
			for _, f := range channelFields[ch.ID] {
				if f.secret {
					if v := text(secIn[f.key], "secrets."+f.key, 4000); v != "" {
						secrets[f.key] = s.storeSecret(ch.ID, f.key, v)
						changed = append(changed, "secrets."+f.key)
					}
					continue
				}
				v := text(cfgIn[f.key], "config."+f.key, 500)
				if p := fieldProblem(f.kind, v); p != "" {
					api.BadField("config."+f.key, "config.%s is not a valid %s", f.key, p)
				}
				if v != "" {
					if f.kind == "phone" {
						v = NormalisePhone(v)
					}
					config[f.key] = v
				}
			}
			quota := intIn(b["daily_quota"], "daily_quota", 0, 1_000_000, "daily_quota must be a whole number from 0 to 1000000")
			rate := intIn(b["rate_per_minute"], "rate_per_minute", 1, 6000, "rate_per_minute must be from 1 to 6000")
			optIn, _ := b["requires_opt_in"].(bool)
			if ch.ID == "whatsapp" && b["requires_opt_in"] == false {
				api.BadField("requires_opt_in", "WhatsApp always requires an opt-in")
			}
			ch.Config, ch.X.Secrets, ch.DailyQuota, ch.RatePerMinute = config, secrets, quota, rate
			ch.RequiresOptIn = ch.ID == "whatsapp" || optIn
			missing := missingFields(ch.ID, config, secrets)
			ch.Status, ch.StatusDetail = "connected", ""
			if len(missing) > 0 {
				ch.Status, ch.StatusDetail = "not_configured", "missing: "+strings.Join(missing, ", ")
			}
			ch.UpdatedAt = c.Now
			t.Put(kChannels, ch.ID, ch)
			out = s.channelView(ch, c.Now)
		})
		// Secret values are never logged: only which were replaced.
		c.Audit("update channel", out.Name, "secrets_replaced", changed, "status", out.Status)
		c.Reply(200, out)
	})
	s.handle(mux, "POST /v1/channels/{id}/test", update, func(c *call) {
		to := text(c.decode(false)["to"], "to", 320)
		var ch *Channel
		c.read(func(t tx) { ch = mustChannel(t, c.Path("id")) })
		if !validAddress(ch.ID, to) {
			api.BadField("to", "to is not a valid %s address", ch.ID)
		}
		if ch.Status != "connected" {
			api.Refuse(apierr.BroadcastChannelNotConnected, "the %s channel is not connected", ch.ID)
		}
		res := s.testSend(c.Ctx(), ch, to, Message{Subject: "Test message", Body: "Test message from " + senderOf(ch.ID, ch.Config) + "."}, c.Now)
		c.write(func(t tx) {
			x := mustChannel(t, ch.ID)
			x.LastTest = &LastTest{At: res.At, To: normaliseAddress(ch.ID, to), OK: res.OK, Detail: res.Detail}
			t.Put(kChannels, x.ID, x)
		})
		c.Audit("test channel", nameOf("broadcast_channel", ch.ID), "ok", res.OK)
		c.Reply(200, res)
	})
	s.handle(mux, "GET /v1/settings", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, getSettings(t)) })
	})
	s.handle(mux, "PUT /v1/settings", update, func(c *call) {
		in := settingsInput(c.decode(false))
		c.write(func(t tx) { t.Put(kSettings, "policy", in) })
		c.Audit("update sending policy", nameOf("broadcast_channel", "policy"), "approval_priorities", in.ApprovalPriorities, "quiet_hours", in.QuietHours.Enabled)
		c.Reply(200, in)
	})
}

type testResult struct {
	OK     bool      `json:"ok"`
	Detail string    `json:"detail"`
	At     time.Time `json:"at"`
}

// testSend sends one message now, outside any transaction, and says how it went.
func (s *Service) testSend(ctx context.Context, ch *Channel, to string, m Message, now time.Time) testResult {
	m.Channel, m.To, m.Test, m.At = ch.ID, normaliseAddress(ch.ID, to), true, now
	if m.Language == "" {
		m.Language = "id"
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	res, err := s.provider(ch.ID).Send(ctx, s.creds(ch), m)
	if err != nil {
		se := asSendError(err)
		slog.Warn("broadcast: test message failed", "channel", ch.ID, "reason", se.Reason)
		return testResult{OK: false, Detail: se.Error(), At: now}
	}
	return testResult{OK: true, Detail: res.Detail, At: now}
}

var hhmmRe = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)

func settingsInput(b map[string]any) *Settings {
	q, _ := b["quiet_hours"].(map[string]any)
	clock := func(v any, f string) string {
		s, _ := v.(string)
		if !hhmmRe.MatchString(s) {
			api.BadField(f, "%s must be HH:MM", f)
		}
		return s
	}
	days := intIn(b["retention_days"], "retention_days", 30, 3650, "retention_days must be between 30 and 3650")
	words := func(v any, f string) []string {
		out := []string{}
		for _, w := range strList(v, f) {
			if w = strings.ToUpper(strings.TrimSpace(w)); w != "" {
				out = append(out, w)
			}
		}
		return uniq(out)
	}
	stop := words(b["stop_keywords"], "stop_keywords")
	if len(stop) == 0 {
		api.BadField("stop_keywords", "stop_keywords needs at least one word: people must always be able to opt out")
	}
	enabled, _ := q["enabled"].(bool)
	out := &Settings{
		QuietHours:         QuietHours{Enabled: enabled, Start: clock(q["start"], "quiet_hours.start"), End: clock(q["end"], "quiet_hours.end"), Timezone: oneOf(q["timezone"], timezones, "quiet_hours.timezone", "Asia/Jakarta")},
		ApprovalPriorities: []string{},
		DefaultTimezone:    oneOf(b["default_timezone"], timezones, "default_timezone", "Asia/Jakarta"),
		RetentionDays:      days,
		StopKeywords:       stop,
		AckKeywords:        words(b["ack_keywords"], "ack_keywords"),
	}
	for _, p := range strList(b["approval_priorities"], "approval_priorities") {
		out.ApprovalPriorities = append(out.ApprovalPriorities, oneOf(p, priorities, "approval_priorities", ""))
	}
	out.ApprovalPriorities = uniq(out.ApprovalPriorities)
	return out
}
