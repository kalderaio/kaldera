package watchdog

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/alarms"
	"github.com/openkaldera/kaldera/platform/internal/health"
)

type fake struct {
	mu       sync.Mutex
	now      time.Time
	down     bool
	health   time.Time
	data     time.Time
	gateway  time.Time
	skewed   time.Time
	alarms   time.Time
	alarm    string
	token    string
	refuse   bool
	messages []Message
	pings    int
}

func (f *fake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	w.Header().Set("Date", f.now.UTC().Format(http.TimeFormat))
	switch {
	case r.URL.Path == "/hook":
		if f.refuse {
			http.Error(w, `{"description":"not today"}`, http.StatusBadGateway)
			return
		}
		var m Message
		_ = json.NewDecoder(r.Body).Decode(&m)
		f.messages = append(f.messages, m)
	case r.URL.Path == "/ping":
		f.pings++
	case f.down:
		http.Error(w, "down", http.StatusBadGateway)
	case r.URL.Path == "/healthz":
	case r.Header.Get("Authorization") != "Bearer "+f.token:
		http.Error(w, "no", http.StatusUnauthorized)
	case r.URL.Path == "/api/health/v1/health":
		_ = json.NewEncoder(w).Encode(health.Report{At: f.health, Streams: []health.StreamHops{
			{SID: "a", Gateway: &f.gateway, Ingest: &f.data}, {SID: "b", Archive: &f.skewed}}})
	case r.URL.Path == "/api/alarms/v1/sources":
		_ = json.NewEncoder(w).Encode(map[string]any{"sources": []alarms.SourceStatus{
			{Source: "lahar", LastOK: &f.now}, {Source: "health", LastOK: &f.alarms}}})
	case r.URL.Path == "/api/alarms/v1/alarms":
		open := []alarms.Alarm{{Title: "Quiet one", State: "raised"}}
		if f.alarm != "" {
			open = append(open, alarms.Alarm{Title: "Tremor", State: "raised", Steps: []alarms.Step{{Status: f.alarm}}})
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"alarms": open})
	default:
		http.NotFound(w, r)
	}
}

type rig struct {
	t *testing.T
	f *fake
	w *Watchdog
}

func setup(t *testing.T, extra, dir string) *rig {
	t.Helper()
	f := &fake{now: time.Date(2026, 1, 2, 9, 0, 0, 0, time.UTC), token: "right"}
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	r := &rig{t: t, f: f}
	r.w = New(r.config(srv.URL, extra), dir)
	r.w.now = func() time.Time { f.mu.Lock(); defer f.mu.Unlock(); return f.now }
	r.w.start = f.now
	r.w.finished = f.now
	r.alive()
	return r
}

func (r *rig) config(url, extra string) *Config {
	r.t.Helper()
	c, err := Parse([]byte(strings.ReplaceAll(`{"name":"Office","listen":":0","checks":[
		{"id":"kaldera","kind":"kaldera","url":"URL/","token":"${TOKEN}"}`+extra+`],
		"notify":[{"id":"team","kind":"webhook","url":"URL/hook"}],"ping":{"url":"URL/ping"}}`, "URL", url)),
		func(k string) (string, bool) { return "right", k == "TOKEN" })
	if err != nil {
		r.t.Fatal(err)
	}
	return c
}

func (r *rig) alive() {
	f := r.f
	f.down, f.token, f.alarm, f.refuse = false, "right", "", false
	f.health, f.data, f.gateway, f.skewed, f.alarms = f.now, f.now, f.now, f.now, f.now
}

// round moves the clock, applies the change and returns what was sent.
func (r *rig) round(change func(*fake)) []Message {
	r.f.mu.Lock()
	r.f.now = r.f.now.Add(30 * time.Second)
	r.alive()
	if change != nil {
		change(r.f)
	}
	r.f.messages = nil
	r.f.mu.Unlock()
	r.w.Round(context.Background())
	r.f.mu.Lock()
	defer r.f.mu.Unlock()
	return r.f.messages
}

func (r *rig) none(change func(*fake)) {
	r.t.Helper()
	if m := r.round(change); len(m) != 0 {
		r.t.Fatalf("unexpected message: %+v", m)
	}
}

func (r *rig) one(kind, text string, change func(*fake)) Message {
	r.t.Helper()
	m := r.round(change)
	if len(m) != 1 || m[0].Kind != kind || !strings.Contains(m[0].Text, text) {
		r.t.Fatalf("want one %s with %q, got %+v", kind, text, m)
	}
	return m[0]
}

func TestOutage(t *testing.T) {
	r := setup(t, "", t.TempDir())
	r.one("daily", "Everything it checks is working", nil)
	down := func(f *fake) { f.down = true }
	r.none(down)
	r.none(nil)
	r.none(down)
	r.none(down)
	m := r.one("alert", "since 2 Jan 09:02 UTC", down)
	if m.Title != "Office: Kaldera's console answers with an error (HTTP 502)" {
		t.Fatal(m.Title)
	}
	for range 119 {
		r.none(down)
	}
	r.one("alert", "Still wrong", down)
	r.none(nil)
	r.one("recovered", "Kaldera can be reached. It began 2 Jan 09:02 UTC and lasted 62 minutes", nil)
	r.none(nil)
	if r.f.pings == 0 {
		t.Fatal("no ping")
	}
}

func TestSilentFailures(t *testing.T) {
	for name, c := range map[string]struct {
		change func(*fake)
		want   string
	}{
		"evaluator stopped": {func(f *fake) { f.health = f.now.Add(-3 * time.Minute) }, "stopped checking its own health 3 minutes ago"},
		"no data":           {func(f *fake) { f.data, f.skewed, f.gateway = f.now.Add(-time.Hour), time.Time{}, time.Time{} }, "No new data from any station for 60 minutes ("},
		"clock ahead":       {func(f *fake) { f.data, f.skewed, f.gateway = f.now.Add(-time.Hour), f.now.Add(time.Hour), time.Time{} }, "No new data from any station"},
		"stuck at gateway":  {func(f *fake) { f.data, f.skewed = f.now.Add(-time.Hour), time.Time{} }, "still arrives at a gateway"},
		"alarms stopped":    {func(f *fake) { f.alarms = f.now.Add(-6 * time.Minute) }, "stopped evaluating alarms 6 minutes ago"},
		"token":             {func(f *fake) { f.token = "other" }, "refuses the watchdog's token (HTTP 401)"},
		"nobody paged":      {func(f *fake) { f.alarm = "no_contact" }, "could not tell anyone about an alarm: Tremor"},
	} {
		t.Run(name, func(t *testing.T) {
			r := setup(t, "", "")
			r.round(nil)
			r.none(c.change)
			r.none(c.change)
			r.one("alert", c.want, c.change)
		})
	}
	r := setup(t, "", "")
	r.round(nil)
	for range 5 {
		r.none(func(f *fake) { f.alarm = "sent" })
	}
}

func TestMessagesWaitForTheirWayOut(t *testing.T) {
	r := setup(t, "", "")
	r.round(nil)
	pings := r.f.pings
	for range 5 {
		r.none(func(f *fake) { f.down, f.refuse = true, true })
	}
	if r.f.pings != pings+2 {
		t.Fatalf("a watchdog that cannot tell anyone must stop its ping: %d after %d", r.f.pings, pings)
	}
	r.one("alert", "HTTP 502", func(f *fake) { f.down = true })
}

func TestOneWayOutIsBroken(t *testing.T) {
	r := setup(t, "", "")
	n := r.w.cfg.Notify[0]
	n.ID, n.URL = "broken", strings.TrimSuffix(n.URL, "/hook")+"/nowhere"
	r.w.cfg.Notify = append(r.w.cfg.Notify, n)
	r.round(nil)
	r.none(nil)
	r.none(nil)
	r.one("alert", "messages to broken are not being accepted", nil)
	if r.f.pings != 4 {
		t.Fatal("one working way out is enough to keep the ping", r.f.pings)
	}
}

func TestRestartRemembers(t *testing.T) {
	dir := t.TempDir()
	r := setup(t, "", dir)
	r.round(nil)
	down := func(f *fake) { f.down = true }
	for range 3 {
		r.round(down)
	}
	old := r.w
	r.w = New(old.cfg, dir)
	r.w.now = old.now
	r.none(down)
	r.none(nil)
	r.one("recovered", "Kaldera can be reached", nil)
}

func TestDaily(t *testing.T) {
	r := setup(t, "", "")
	r.f.now = time.Date(2026, 1, 2, 7, 0, 0, 0, time.UTC)
	r.one("daily", "Everything", nil)
	r.none(nil)
	r.f.now = time.Date(2026, 1, 2, 8, 0, 0, 0, time.UTC)
	r.one("daily", "Everything", nil)
	r.none(nil)
	r.f.now = time.Date(2026, 1, 3, 8, 0, 0, 0, time.UTC)
	r.one("daily", "Wrong at this moment", func(f *fake) { f.down = true })
}

func TestBeat(t *testing.T) {
	r := setup(t, `,{"id":"other-site","kind":"beat","token":"${TOKEN}","within":"2m"}`, "")
	beat := func(id, token string) int {
		req := httptest.NewRequest(http.MethodPost, "/beat/"+id, nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		r.w.Handler().ServeHTTP(rec, req)
		return rec.Code
	}
	r.round(nil)
	if a, b, c := beat("other-site", "wrong"), beat("kaldera", "right"), beat("other-site", "right"); a != 401 || b != 401 || c != 204 {
		t.Fatal(a, b, c)
	}
	for range 6 {
		r.none(nil)
	}
	r.one("alert", "other-site has been silent for 3 minutes", nil)
	beat("other-site", "right")
	r.none(nil)
	r.one("recovered", "other-site reports in", nil)
}

func TestParseRefuses(t *testing.T) {
	env := func(string) (string, bool) { return "", false }
	for in, want := range map[string]string{
		`{}`:                      "name is required",
		`{"nmae":"x"}`:            "unknown field",
		`{"name":"x","every":30}`: "a duration is text",
		`{"name":"x","checks":[{"id":"a","kind":"http","url":"example.org"}]}`:                                               "full http or https",
		`{"name":"x","checks":[{"id":"a","kind":"kaldera","url":"https://a","token":"${NOPE}"}]}`:                            "NOPE is not set",
		`{"name":"x","checks":[{"id":"a","kind":"beat","token":"t"}]}`:                                                       "listen is required",
		`{"name":"x","notify":[{"id":"m","kind":"email","host":"h","from":"a@b","to":["a@b\r\nBcc: c@d"]}]}`:                 "not a plain email",
		`{"name":"x","notify":[{"id":"m","kind":"email","host":"h","from":"a@b","to":["a@b"],"plain":true,"password":"p"}]}`: "never sent without TLS",
	} {
		if _, err := Parse([]byte(in), env); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: got %v, want %q", in, err, want)
		}
	}
}

func TestTheExampleIsValid(t *testing.T) {
	b, err := os.ReadFile("../../../deploy/systemd/watchdog.example.json")
	if err != nil {
		t.Fatal(err)
	}
	envFile, err := os.ReadFile("../../../deploy/systemd/watchdog.env.example")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Parse(b, func(k string) (string, bool) { return "https://x", strings.Contains(string(envFile), "\n"+k+"=") }); err != nil {
		t.Fatal(err)
	}
}

func TestTelegram(t *testing.T) {
	var path string
	var got map[string]string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		path = r.URL.Path
		_ = json.NewDecoder(r.Body).Decode(&got)
		if got["chat_id"] != "42" {
			http.Error(w, `{"description":"chat not found"}`, http.StatusBadRequest)
		}
	}))
	c := &Config{client: &http.Client{Timeout: time.Second}}
	n := NotifyConfig{Kind: "telegram", URL: srv.URL, Token: "secret", ChatID: "42"}
	if err := c.send(context.Background(), n, Message{Title: "a", Text: "b"}); err != nil || path != "/botsecret/sendMessage" || got["text"] != "a\n\nb" {
		t.Fatal(err, path, got)
	}
	n.ChatID = "1"
	if err := c.send(context.Background(), n, Message{}); err == nil || !strings.Contains(err.Error(), "chat not found") {
		t.Fatal(err)
	}
	srv.Close()
	if err := c.send(context.Background(), n, Message{}); err == nil || strings.Contains(err.Error(), "secret") {
		t.Fatalf("the error must not hold the token: %v", err)
	}
}

func TestEmail(t *testing.T) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	mail := make(chan string, 1)
	go func() {
		c, err := l.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		in := bufio.NewReader(c)
		fmt.Fprint(c, "220 x\r\n")
		var body strings.Builder
		data := false
		for {
			line, err := in.ReadString('\n')
			if err != nil {
				return
			}
			switch {
			case data && line == ".\r\n":
				data = false
				mail <- body.String()
				fmt.Fprint(c, "250 ok\r\n")
			case data:
				body.WriteString(line)
			case strings.HasPrefix(line, "DATA"):
				data = true
				fmt.Fprint(c, "354 go\r\n")
			case strings.Contains(line, "gone@"):
				fmt.Fprint(c, "550 no such person\r\n")
			default:
				fmt.Fprint(c, "250 x\r\n")
			}
		}
	}()
	conf, err := newClient("")
	if err != nil {
		t.Fatal(err)
	}
	c := &Config{client: conf}
	n := NotifyConfig{Kind: "email", Host: "127.0.0.1", Port: l.Addr().(*net.TCPAddr).Port, From: "watchdog@example.org",
		To: []string{"gone@example.org", "duty@example.org"}, Plain: true}
	if err := c.send(context.Background(), n, Message{Title: "Pos: tidak ada data – café", Text: "- line", At: time.Now()}); err != nil {
		t.Fatal(err)
	}
	if got := <-mail; !strings.Contains(got, "Subject: =?utf-8?q?") || !strings.Contains(got, "\r\n\r\n- line") {
		t.Fatal(got)
	}
}
