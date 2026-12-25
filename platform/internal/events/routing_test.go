package events

// Alert routing: configuration, messages, and delivery to fake channels against PostgreSQL.

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func TestRoutingConfig(t *testing.T) {
	base := func() Config {
		c := testConfig()
		c.Routing.Channels = map[string]Channel{"hook": {Kind: "webhook", Secret: "hook-url"}}
		c.Routing.Routes = []Route{{Name: "all", Channels: []string{"hook"}}}
		return c
	}
	c := base()
	if err := c.resolve(); err != nil || c.Routing.Language != "id" || strings.Join(c.Routing.Routes[0].Transitions, ",") != "firing,resolved" {
		t.Fatalf("defaults: %v %+v", err, c.Routing)
	}
	for name, f := range map[string]func(*Config){
		"unknown channel": func(c *Config) { c.Routing.Routes[0].Channels = []string{"nope"} },
		"bad kind":        func(c *Config) { c.Routing.Channels["hook"] = Channel{Kind: "sms", Secret: "x"} },
		"no target":       func(c *Config) { c.Routing.Channels["hook"] = Channel{Kind: "telegram", ChatID: "1"} },
		"no url secret":   func(c *Config) { c.Routing.Channels["hook"] = Channel{Kind: "webhook"} },
		"secret path":     func(c *Config) { c.Routing.Channels["hook"] = Channel{Kind: "webhook", Secret: "../../etc/passwd"} },
		"bad name":        func(c *Config) { c.Routing.Channels["Hook One"] = Channel{Kind: "webhook", Secret: "x"} },
		"bad address": func(c *Config) {
			c.Routing.Channels["hook"] = Channel{Kind: "email", To: []string{"not an address"}, SMTP: "mail:25", From: "a@b.c"}
		},
		"password without user": func(c *Config) {
			c.Routing.Channels["hook"] = Channel{Kind: "email", To: []string{"x@b.c"}, SMTP: "mail:25", From: "a@b.c", Secret: "pw"}
		},
		"console url":     func(c *Config) { c.Routing.ConsoleURL = "javascript:alert(1)" },
		"bad severity":    func(c *Config) { c.Routing.Routes[0].Severities = []string{"page"} },
		"bad transition":  func(c *Config) { c.Routing.Routes[0].Transitions = []string{"started"} },
		"language":        func(c *Config) { c.Routing.Language = "jv" },
		"duplicate route": func(c *Config) { c.Routing.Routes = append(c.Routing.Routes, c.Routing.Routes[0]) },
	} {
		c := base()
		f(&c)
		if err := c.resolve(); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	// The console's view never shows paths or secrets.
	c = testConfig()
	c.Routing.Channels = map[string]Channel{"hook": {Kind: "webhook", Secret: "hook-url"}, "tg": {Kind: "telegram", ChatID: "-100", Secret: "tg-token"}}
	v, _ := json.Marshal(c.Routing.View())
	if !strings.Contains(string(v), "(URL in secret hook-url)") || !strings.Contains(string(v), "chat -100") {
		t.Fatalf("view: %s", v)
	}
}

func TestChannelSecretsStayOutOfErrors(t *testing.T) {
	dir := t.TempDir()
	old := SecretsDir
	SecretsDir = dir
	t.Cleanup(func() { SecretsDir = old })
	_ = os.WriteFile(filepath.Join(dir, "hook-url"), []byte("http://127.0.0.1:1/hooks/s3cr3t-path?token=s3cr3t\n"), 0o600)
	err := Channel{Kind: "webhook", Secret: "hook-url"}.Send(context.Background(), Notification{Text: "x"})
	if err == nil || strings.Contains(err.Error(), "s3cr3t") {
		t.Fatalf("error: %v", err)
	}
	err = Channel{Kind: "slack", Secret: "missing"}.Send(context.Background(), Notification{Text: "x"})
	if err == nil || err.Error() != "secret missing cannot be read" || strings.Contains(err.Error(), dir) {
		t.Fatalf("missing secret: %v", err)
	}
	if _, err := readSecret("../hook-url"); err == nil {
		t.Fatal("a path outside the secret store was read")
	}
}

func TestRoutingSettingsDocument(t *testing.T) {
	ok := json.RawMessage(`{"channels":{"duty":{"kind":"telegram","chat_id":"-100","secret":"tg-token"}},"routes":[{"name":"all","channels":["duty"]}]}`)
	out, err := ValidateRoutingSettings(RoutingScope, ok)
	if err != nil || !strings.Contains(string(out), `"language":"id"`) || !strings.Contains(string(out), `"transitions":["firing","resolved"]`) {
		t.Fatalf("normalised: %v %s", err, out)
	}
	for name, c := range map[string]struct{ scope, doc string }{
		"other scope":   {"volcano1", string(ok)},
		"unknown field": {RoutingScope, `{"channels":{"duty":{"kind":"telegram","chat_id":"-100","token_file":"/run/t"}}}`},
		"bad route":     {RoutingScope, `{"routes":[{"name":"all","channels":["nope"]}]}`},
	} {
		if _, err := ValidateRoutingSettings(c.scope, json.RawMessage(c.doc)); err == nil {
			t.Errorf("%s accepted", name)
		}
	}

	s := &Settings{Store: settingsdoc.New(&settingsdoc.File{}), RoutingStore: settingsdoc.New(&settingsdoc.File{})}
	seed := filepath.Join(t.TempDir(), "seed.json")
	_ = os.WriteFile(seed, []byte(`{"kind":"events.routing","scopes":{"routing":`+string(ok)+`}}`), 0o600)
	if seeded, err := s.SeedRouting(context.Background(), seed); err != nil || !seeded {
		t.Fatalf("seed: %v %v", seeded, err)
	}
	if r := s.Config().Routing; len(r.Routes) != 1 || r.Channels["duty"].Secret != "tg-token" {
		t.Fatalf("routing after the seed: %+v", r)
	}
	if seeded, _ := s.SeedRouting(context.Background(), seed); seeded {
		t.Fatal("seeded twice")
	}
}

func TestMessages(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Jakarta")
	a := Alert{ID: "a1", DisplayName: "VT swarm", Severity: "warning", Measure: "count", Types: []string{"VTA", "VTB"}, WindowS: 3600,
		Threshold: 15, Value: 17, Peak: 21, StartedAt: time.Date(2026, 11, 28, 3, 0, 0, 0, time.UTC)}
	subj, text := Message("id", a, "firing", "", 0, loc, "https://console.lan/", "Volcano 1")
	if subj != "PERINGATAN · Volcano 1: VT swarm (aktif)" || !strings.Contains(text, "17 kejadian VTA, VTB dalam 1 h (ambang 15)") ||
		!strings.Contains(text, "Sejak 2026-11-28 10:00 WIB") || !strings.Contains(text, "https://console.lan/picker/alerts?alert=a1") {
		t.Fatalf("id: %q\n%s", subj, text)
	}
	a.Measure, a.Value, a.Threshold, a.Peak, a.WindowS = "energy_j", 6.2e9, 5e9, 6.2e9, 86400
	subj, text = Message("en", a, "escalation", "", 600, loc, "", "Volcano 1")
	if !strings.Contains(subj, "not acknowledged after 10 min") || !strings.Contains(text, "energy 6.20 GJ from VTA, VTB in 1 d (threshold 5.00 GJ)") {
		t.Fatalf("en: %q\n%s", subj, text)
	}
	if _, text = Message("en", a, "acknowledged", "ana", 0, loc, "", "Volcano 1"); !strings.Contains(text, "acknowledged by ana") {
		t.Fatalf("acknowledged: %s", text)
	}
}

// fakeSMTP accepts one connection at a time and records each message's recipients and data.
func fakeSMTP(t *testing.T) (addr string, got func() []string) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	var msgs []string
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				say := func(s string) { io.WriteString(c, s+"\r\n") }
				say("220 fake")
				var rcpt []string
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						return
					}
					cmd := strings.ToUpper(strings.TrimSpace(line))
					switch {
					case strings.HasPrefix(cmd, "EHLO"), strings.HasPrefix(cmd, "HELO"):
						say("250 fake")
					case strings.HasPrefix(cmd, "RCPT TO:"):
						rcpt = append(rcpt, strings.TrimSpace(line[8:]))
						say("250 ok")
					case cmd == "DATA":
						say("354 go")
						var data strings.Builder
						for {
							l, _ := r.ReadString('\n')
							if l == ".\r\n" || l == "" {
								break
							}
							data.WriteString(l)
						}
						mu.Lock()
						msgs = append(msgs, strings.Join(rcpt, ",")+"\n"+data.String())
						mu.Unlock()
						say("250 queued")
					case cmd == "QUIT":
						say("221 bye")
						return
					default:
						say("250 ok")
					}
				}
			}(c)
		}
	}()
	t.Cleanup(func() { ln.Close() })
	return ln.Addr().String(), func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), msgs...) }
}

type recorder struct {
	mu     sync.Mutex
	bodies []string
	fail   bool
}

func (r *recorder) server(t *testing.T) *httptest.Server {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.fail {
			http.Error(w, "down", 503)
			return
		}
		r.bodies = append(r.bodies, req.URL.Path+" "+string(b))
	}))
	t.Cleanup(s.Close)
	return s
}

func (r *recorder) got() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.bodies...)
}

func TestRouting(t *testing.T) {
	e := setup(t)
	ctx := context.Background()
	old := OutboxDelay
	OutboxDelay = 0
	t.Cleanup(func() { OutboxDelay = old })

	hook, chat, tg, broken := &recorder{}, &recorder{}, &recorder{}, &recorder{fail: true}
	hookSrv, chatSrv, tgSrv, brokenSrv := hook.server(t), chat.server(t), tg.server(t), broken.server(t)
	oldTG := TelegramAPI
	TelegramAPI = tgSrv.URL
	t.Cleanup(func() { TelegramAPI = oldTG })
	dir := t.TempDir()
	oldDir := SecretsDir
	SecretsDir = dir
	t.Cleanup(func() { SecretsDir = oldDir })
	for name, v := range map[string]string{"tg": "123:ABC\n", "hook": hookSrv.URL + "/alerts", "chat": chatSrv.URL + "/hooks/x", "broken": brokenSrv.URL} {
		_ = os.WriteFile(filepath.Join(dir, name), []byte(v), 0o600)
	}
	smtpAddr, mails := fakeSMTP(t)

	cfg := e.cfg
	cfg.Routing = Routing{Language: "en", ConsoleURL: "https://console.lan", Channels: map[string]Channel{
		"hook":   {Kind: "webhook", Secret: "hook"},
		"chat":   {Kind: "slack", Secret: "chat"},
		"duty":   {Kind: "telegram", ChatID: "-100", Secret: "tg"},
		"seismo": {Kind: "email", To: []string{"seismo@office.lan"}, SMTP: smtpAddr, From: "kal@office.lan"},
		"broken": {Kind: "webhook", Secret: "broken"},
	}, Routes: []Route{
		{Name: "everything", Transitions: []string{"firing", "acknowledged", "resolved"}, Channels: []string{"hook"}},
		{Name: "duty", Severities: []string{"warning", "critical"}, Channels: []string{"duty", "chat", "broken"}},
		{Name: "escalate", Severities: []string{"warning"}, EscalateAfterS: 600, Channels: []string{"seismo"}},
		{Name: "info-only", Severities: []string{"info"}, Channels: []string{"seismo"}},
	}}
	if err := cfg.resolve(); err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 11, 28, 3, 0, 0, 0, time.UTC)
	for i := range 3 {
		e.do("POST", "/v1/events", analyst, input(at.Add(time.Duration(i)*time.Minute).Format(time.RFC3339), "VTA"))
	}
	rule := cfg.Volcanoes[0].Alerts.Rules[0]
	if tr, err := e.store.EvaluateRule(ctx, "volcano1", rule, at.Add(5*time.Minute)); err != nil || tr == nil || tr.Transition != "firing" {
		t.Fatalf("firing: %v %+v", err, tr)
	}
	now := at.Add(5 * time.Minute)
	r := &Router{Store: e.store, Config: cfg, Now: func() time.Time { return now }}
	if err := r.Dispatch(ctx); err != nil {
		t.Fatal(err)
	}
	if g := hook.got(); len(g) != 1 || !strings.Contains(g[0], `"transition":"firing"`) || !strings.Contains(g[0], `"rule_id":"vt-swarm"`) {
		t.Fatalf("webhook: %v", g)
	}
	if g := chat.got(); len(g) != 1 || !strings.Contains(g[0], `"text":"WARNING · Volcano 1: VT swarm (firing)`) {
		t.Fatalf("chat: %v", g)
	}
	if g := tg.got(); len(g) != 1 || !strings.HasPrefix(g[0], "/bot123:ABC/sendMessage ") || !strings.Contains(g[0], `"chat_id":"-100"`) {
		t.Fatalf("telegram: %v", g)
	}
	if len(mails()) != 0 {
		t.Fatal("the info route must not match a warning; the escalation is not due yet")
	}
	// A second pass sends nothing again; the broken channel waits for its retry.
	if err := r.Dispatch(ctx); err != nil {
		t.Fatal(err)
	}
	if len(hook.got()) != 1 || len(tg.got()) != 1 {
		t.Fatal("a delivery must be sent once")
	}

	// Ten minutes later, still unacknowledged: one escalation e-mail.
	now = at.Add(16 * time.Minute)
	r.Dispatch(ctx)
	r.Dispatch(ctx)
	m := mails()
	if len(m) != 1 || !strings.HasPrefix(m[0], "<seismo@office.lan>") || !strings.Contains(m[0], "Subject: WARNING · Volcano 1") &&
		!strings.Contains(m[0], "Subject: =?UTF-8?B?") {
		t.Fatalf("escalation mail: %v", m)
	}
	if !strings.Contains(m[0], "not acknowledged after 10 min") {
		t.Fatalf("escalation text: %s", m[0])
	}

	// Acknowledged: the webhook route hears it; the duty route (firing, resolved) does not.
	_, _, b := e.do("GET", "/v1/alerts?state=firing", viewer, nil)
	var list struct{ Alerts []Alert }
	json.Unmarshal(b, &list)
	id := list.Alerts[0].ID
	e.do("POST", "/v1/alerts/"+id+"/acknowledge", analyst, nil)
	r.Dispatch(ctx)
	if g := hook.got(); len(g) != 2 || !strings.Contains(g[1], `"transition":"acknowledged"`) || len(tg.got()) != 1 {
		t.Fatalf("acknowledged: hook %v, telegram %d", g, len(tg.got()))
	}

	// The broken channel: retried with backoff, then failed after 30 minutes; visible in the deliveries.
	now = at.Add(50 * time.Minute)
	for range 3 {
		r.Dispatch(ctx)
	}
	_, _, b = e.do("GET", "/v1/alerts/"+id+"/deliveries", viewer, nil)
	var ds struct{ Deliveries []Delivery }
	json.Unmarshal(b, &ds)
	byChannel := map[string]Delivery{}
	for _, d := range ds.Deliveries {
		if d.Transition != "acknowledged" {
			byChannel[d.Channel+"/"+d.Transition] = d
		}
	}
	if d := byChannel["broken/firing"]; d.Status != "failed" || d.Attempts < 2 || !strings.Contains(d.LastError, "503") {
		t.Fatalf("broken: %+v", d)
	}
	if d := byChannel["seismo/escalation"]; d.Status != "sent" || !d.Escalation || d.SentAt == nil {
		t.Fatalf("escalation: %+v", d)
	}
	if d := byChannel["duty/firing"]; d.Status != "sent" || d.Kind != "telegram" {
		t.Fatalf("telegram: %+v", d)
	}

	// The routing view is readable; sending a test message is for administrators only.
	if code, _, _ := e.do("POST", "/v1/alert-routing/test", analyst, map[string]string{"channel": "hook"}); code != 403 {
		t.Fatalf("test message by an analyst: %d", code)
	}
	if code, _, _ := e.do("GET", "/v1/alert-routing", viewer, nil); code != 200 {
		t.Fatalf("routing view: %d", code)
	}
}
