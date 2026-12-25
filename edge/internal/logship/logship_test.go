package logship

import (
	"bytes"
	"context"
	"fmt"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

const deviceToken = "dev-device-ST01-0000000000000001"

func TestRedact(t *testing.T) {
	r := redactor{token: deviceToken}
	cases := map[string]string{
		`{"level":"warn","msg":"login","password":"hunter2","api_key":"abc","n":3}`:     `{"level":"warn","msg":"login","password":"[REDACTED]","api_key":"[REDACTED]","n":3}`,
		`{"auth":{"Token": "x y"},"SECRET":42,"msg":"ok"}`:                              `{"auth":{"Token": "[REDACTED]"},"SECRET":"[REDACTED]","msg":"ok"}`,
		`level=WARN msg="retry" token=abc123 db_password="a b c" station=ST01`:          `level=WARN msg="retry" token=[REDACTED] db_password=[REDACTED] station=ST01`,
		`GET /x?api_key=abc&station=ST01`:                                               `GET /x?api_key=[REDACTED]&station=ST01`,
		`connecting with secret: s3cr3t to port 502`:                                    `connecting with secret: [REDACTED] to port 502`,
		`Authorization: Bearer eyJhbGciOi.payload.sig-_x`:                               `Authorization: Bearer [REDACTED]`,
		`curl -H "authorization: bearer abc/def+=="`:                                    `curl -H "authorization: bearer [REDACTED]"`,
		`upload failed: token ` + deviceToken + ` refused`:                              `upload failed: token [REDACTED] refused`,
		`level=WARN msg="uplink" err="status 401 for ` + deviceToken + `"`:              `level=WARN msg="uplink" err="status 401 for [REDACTED]"`,
		`level=INFO msg="segments uploaded" sid=FDSN:XX_ST01_CM_Y_I_V files=1 port=502`: `level=INFO msg="segments uploaded" sid=FDSN:XX_ST01_CM_Y_I_V files=1 port=502`,
		`{"msg":"reading","channel":"tilt-x","value":1.5}`:                              `{"msg":"reading","channel":"tilt-x","value":1.5}`,
		`tilt-reader 1.0.0 on ST01, port 502`:                                           `tilt-reader 1.0.0 on ST01, port 502`,
		`no reply on port 502; retrying (api_key=abc) [token=x]`:                        `no reply on port 502; retrying (api_key=[REDACTED]) [token=[REDACTED]]`,
		`level=WARN msg="token: abc" k=v`:                                               `level=WARN msg="token: [REDACTED]" k=v`,
	}
	for in, want := range cases {
		if got := r.redact(in); got != want {
			t.Errorf("redact\n  in %s\n got %s\nwant %s", in, got, want)
		}
	}
}

func TestLineLevel(t *testing.T) {
	cases := map[string]string{
		`{"level":"WARNING","msg":"x"}`:              Warn,
		`{"severity":"error"}`:                       Error,
		`{"Level":"debug"}`:                          Debug,
		`time=2026-11-29T10:00:00Z level=INFO msg=x`: Info,
		`level=WARN+2 msg=x`:                         Warn,
		`lvl="fatal" msg=x`:                          Error,
		`ts=1 level=trace`:                           Debug,
		`2026-11-28 19:02:40 WARN plain text`:        "",
		`{"msg":"no level"}`:                         "",
		`{broken json level=warn`:                    "",
		`level=loud`:                                 "",
	}
	for in, want := range cases {
		got, ok := lineLevel(in)
		if (want == "") == ok || (ok && got != want) {
			t.Errorf("%s: %s %v, want %q", in, got, ok, want)
		}
	}
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type sink struct {
	mu    sync.Mutex
	lines []wire.LogLine
	err   error
}

func (k *sink) push(_ context.Context, p wire.LogPush) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.err != nil {
		return k.err
	}
	if p.StationID != "ST01" {
		return fmt.Errorf("station %s", p.StationID)
	}
	k.lines = append(k.lines, p.Lines...)
	return nil
}

func newShipper(t *testing.T, c *clock, k *sink, opt Options) *Shipper {
	t.Helper()
	if opt.Dir == "" {
		opt.Dir = t.TempDir()
	}
	opt.Station, opt.Token, opt.Push, opt.Now = "ST01", deviceToken, k.push, c.now
	s, err := New(opt)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

// drain writes and uploads everything kept so far.
func drain(t *testing.T, s *Shipper) {
	t.Helper()
	if err := s.flush(); err != nil {
		t.Fatal(err)
	}
	for {
		sent, err := s.sendOnce(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if !sent {
			return
		}
	}
}

func TestLevelsAndPrograms(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{}
	s := newShipper(t, c, k, Options{})
	s.Program("tilt-reader", false, []byte("tilt-reader 1.0.0 on ST01, port 502"))
	s.Program("tilt-reader", true, []byte("no reply from the inclinometer"))
	s.Program("tilt-reader", true, []byte(`{"level":"info","msg":"stderr but info"}`))
	s.Program("tilt-reader", false, []byte(`level=error msg="stdout but error" password=x`))
	s.Add("agent", Info, "level=INFO msg=quiet")
	s.Add("agent", Warn, "level=WARN msg=loud")
	drain(t, s)
	got := []string{}
	for _, l := range k.lines {
		got = append(got, l.Service+" "+l.Level+" "+l.Line)
	}
	want := []string{
		"program:tilt-reader warn no reply from the inclinometer",
		`program:tilt-reader error level=error msg="stdout but error" password=[REDACTED]`,
		"agent warn level=WARN msg=loud",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestRateLimitAndSummary(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{}
	s := newShipper(t, c, k, Options{Rate: 60, Burst: 5})
	for i := range 20 {
		s.Add("agent", Warn, fmt.Sprintf("w%d", i))
	}
	drain(t, s)
	if len(k.lines) != 6 || k.lines[4].Line != "w4" || !strings.Contains(k.lines[5].Line, "dropped=15") || k.lines[5].Service != "agent" {
		t.Fatalf("burst of 5, then one summary of the 15 dropped: %+v", k.lines)
	}
	// One line a second refills the bucket; a summary comes at most once a minute.
	c.add(3 * time.Second)
	for i := range 5 {
		s.Add("agent", Warn, fmt.Sprintf("x%d", i))
	}
	drain(t, s)
	if len(k.lines) != 9 || k.lines[8].Line != "x2" {
		t.Fatalf("after 3 s: %+v", k.lines[6:])
	}
	c.add(time.Minute)
	drain(t, s)
	if len(k.lines) != 10 || !strings.Contains(k.lines[9].Line, "dropped=2") {
		t.Fatalf("summary after a minute: %+v", k.lines[9:])
	}
	drain(t, s)
	if len(k.lines) != 10 {
		t.Fatalf("summary repeated: %+v", k.lines[10:])
	}
}

func TestFullLogsWindow(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{}
	s := newShipper(t, c, k, Options{Rate: 1, FullRate: 600, Burst: 2})
	s.Add("agent", Info, "before")
	s.SetRequest(&wire.LogRequest{Level: Info, Until: c.now().Add(15 * time.Minute)})
	if level, until, ok := s.Full(); !ok || level != Info || !until.Equal(c.now().Add(15*time.Minute)) {
		t.Fatalf("full %s %s %v", level, until, ok)
	}
	s.Add("agent", Debug, "debug is below the request")
	for i := range 4 {
		c.add(100 * time.Millisecond) // the full rate refills ten a second
		s.Add("program:p", Info, fmt.Sprintf("info %d", i))
	}
	// The platform is unreachable; the request still ends at its time.
	k.err = fmt.Errorf("offline")
	c.add(15 * time.Minute)
	s.Add("agent", Info, "after the end")
	if s.Wants(Info) || !s.Wants(Warn) {
		t.Fatal("full logs did not end at until")
	}
	k.err = nil
	drain(t, s)
	got := []string{}
	for _, l := range k.lines {
		got = append(got, l.Line)
	}
	if strings.Join(got, ",") != "info 0,info 1,info 2,info 3" {
		t.Fatalf("lines %v", got)
	}
	s.SetRequest(&wire.LogRequest{Level: Debug, Until: c.now().Add(time.Hour)})
	s.Add("agent", Debug, "debug now")
	s.SetRequest(nil)
	s.Add("agent", Debug, "cleared")
	drain(t, s)
	if last := k.lines[len(k.lines)-1]; last.Line != "debug now" || last.Level != Debug {
		t.Fatalf("debug request: %+v", k.lines)
	}
}

func TestBufferCapAndOffline(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{err: fmt.Errorf("offline")}
	dir := t.TempDir()
	s := newShipper(t, c, k, Options{Dir: dir, MaxBytes: 256 << 10, Rate: 1 << 20, Burst: 1 << 20})
	line := strings.Repeat("x", 1000)
	for i := range 2000 {
		s.Add("agent", Warn, fmt.Sprintf("%05d %s", i, line))
		if i%100 == 99 {
			if err := s.flush(); err != nil {
				t.Fatal(err)
			}
		}
	}
	if pending, _ := s.buf.Pending(); pending > 256<<10 {
		t.Fatalf("buffer holds %d bytes, over the cap", pending)
	}
	if _, err := s.sendOnce(context.Background()); err == nil {
		t.Fatal("offline upload succeeded")
	}
	k.err = nil
	drain(t, s)
	if len(k.lines) == 0 || len(k.lines) > 300 || !strings.HasPrefix(k.lines[len(k.lines)-1].Line, "01999 ") ||
		strings.HasPrefix(k.lines[0].Line, "00000 ") {
		t.Fatalf("%d lines, first %.6s", len(k.lines), k.lines[0].Line)
	}
}

type refused struct{}

func (refused) Error() string   { return "bad request" }
func (refused) Permanent() bool { return true }

func TestPermanentRefusalDropsBatchAndOldLines(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{err: refused{}}
	s := newShipper(t, c, k, Options{})
	s.Add("agent", Warn, "refused")
	drain(t, s)
	k.err = nil
	s.Add("agent", Warn, "too old by the time it is sent")
	s.flush()
	c.add(8 * 24 * time.Hour)
	s.Add("agent", Warn, "fresh")
	drain(t, s)
	if len(k.lines) != 1 || k.lines[0].Line != "fresh" {
		t.Fatalf("%+v", k.lines)
	}
}

func TestLongLinesAreClipped(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{}
	s := newShipper(t, c, k, Options{})
	s.Add("agent", Warn, strings.Repeat("é", MaxLineBytes))
	s.Add("agent", Warn, "bad \xff byte")
	drain(t, s)
	if len(k.lines[0].Line) > MaxLineBytes || !strings.HasSuffix(k.lines[0].Line, "é") || k.lines[1].Line != "bad � byte" {
		t.Fatalf("%d %q", len(k.lines[0].Line), k.lines[1].Line)
	}
}

func TestHandler(t *testing.T) {
	c := &clock{t: time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)}
	k := &sink{}
	s := newShipper(t, c, k, Options{})
	var out bytes.Buffer
	log := slog.New(s.Handler(slog.NewTextHandler(&out, &slog.HandlerOptions{Level: slog.LevelInfo}))).With("station", "ST01")
	log.Info("quiet")
	log.Warn("upload failed", "err", "status 401", "token", deviceToken)
	log.Debug("hidden")
	s.SetRequest(&wire.LogRequest{Level: Debug, Until: c.now().Add(time.Minute)})
	log.Debug("now sent")
	drain(t, s)
	if strings.Count(out.String(), "\n") != 2 || strings.Contains(out.String(), "now sent") || !strings.Contains(out.String(), deviceToken) {
		t.Fatalf("stderr changed:\n%s", out.String())
	}
	if len(k.lines) != 2 || k.lines[0].Line != `level=WARN msg="upload failed" station=ST01 err="status 401" token=[REDACTED]` ||
		k.lines[0].Level != Warn || k.lines[1].Level != Debug || k.lines[1].Service != "agent" {
		t.Fatalf("%+v", k.lines)
	}
}
