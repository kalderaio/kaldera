package watchdog

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	recoverAfter = 2
	maxQueue     = 50
)

type condition struct {
	Fails     int       `json:"fails"`
	OKs       int       `json:"oks"`
	Since     time.Time `json:"since"`
	Alerted   bool      `json:"alerted"`
	AlertedAt time.Time `json:"alerted_at"`
	Text      string    `json:"text"`
}

// state survives a restart, so that a restart neither repeats an alert nor forgets to say that it is over.
type state struct {
	Conditions map[string]*condition `json:"conditions"`
	Queue      map[string][]Message  `json:"queue"`
	LastDaily  string                `json:"last_daily"`
}

type Watchdog struct {
	cfg   *Config
	path  string
	now   func() time.Time
	start time.Time
	st    state

	mu       sync.Mutex
	beats    map[string]time.Time
	finished time.Time
}

// New keeps its state in dir; with none, only in memory.
func New(cfg *Config, dir string) *Watchdog {
	w := &Watchdog{cfg: cfg, now: time.Now, beats: map[string]time.Time{}}
	if dir != "" {
		w.path = filepath.Join(dir, "state.json")
		b, err := os.ReadFile(w.path)
		if err == nil {
			err = json.Unmarshal(b, &w.st)
		}
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			slog.Warn("state not read; starting afresh", "err", err)
			w.st = state{}
		}
	}
	if w.st.Conditions == nil {
		w.st.Conditions = map[string]*condition{}
	}
	if w.st.Queue == nil {
		w.st.Queue = map[string][]Message{}
	}
	w.start = w.now()
	w.finished = w.start
	return w
}

// Run does a round every interval until ctx ends, and calls done after each.
func (w *Watchdog) Run(ctx context.Context, done func()) {
	t := time.NewTicker(time.Duration(w.cfg.Every))
	defer t.Stop()
	for {
		w.Round(ctx)
		if ctx.Err() == nil {
			done()
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (w *Watchdog) Round(ctx context.Context) {
	found := w.look(ctx)
	if ctx.Err() != nil {
		return
	}
	for _, n := range w.cfg.Notify {
		if len(w.cfg.Notify) == 1 {
			break // nobody else to tell
		}
		f := finding{Key: "@" + n.ID, Status: ok, Text: "Messages reach " + n.ID}
		if len(w.st.Queue[n.ID]) > 0 {
			f.Status, f.Text = failed, "The watchdog's messages to "+n.ID+" are not being accepted"
		}
		found = append(found, f)
	}
	w.judge(found)
	w.deliver(ctx)
	w.save()
	w.ping(ctx)
	w.mu.Lock()
	w.finished = w.now()
	w.mu.Unlock()
}

func (w *Watchdog) look(ctx context.Context) []finding {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	several := 0
	for _, k := range w.cfg.Checks {
		if k.Kind == "kaldera" {
			several++
		}
	}
	each := make([][]finding, len(w.cfg.Checks))
	var wg sync.WaitGroup
	for i, k := range w.cfg.Checks {
		wg.Go(func() {
			switch k.Kind {
			case "kaldera":
				each[i] = w.cfg.checkKaldera(ctx, k)
				if several > 1 {
					for j := range each[i] {
						each[i][j].Text = k.ID + ": " + each[i][j].Text
					}
				}
			case "http":
				each[i] = w.cfg.checkHTTP(ctx, k)
			case "beat":
				each[i] = []finding{w.checkBeat(k)}
			}
		})
	}
	wg.Wait()
	return slices.Concat(each...)
}

func (w *Watchdog) checkBeat(k CheckConfig) finding {
	w.mu.Lock()
	last, heard := w.beats[k.ID]
	w.mu.Unlock()
	f := finding{Key: k.ID}
	now, within := w.now(), time.Duration(k.Within)
	switch {
	case heard && now.Sub(last) <= within:
		f.Status, f.Text = ok, k.ID+" reports in"
	case heard:
		f.Status, f.Text = failed, k.ID+" has been silent for "+age(now.Sub(last))
	case now.Sub(w.start) > within:
		f.Status, f.Text = failed, k.ID+" has not reported in since the watchdog started, "+age(now.Sub(w.start))+" ago"
	}
	return f
}

// judge turns the round's findings into messages: a problem is told after FailAfter rounds in a row, again every
// RepeatEvery while it lasts, and once more when it is over.
func (w *Watchdog) judge(found []finding) {
	now := w.now()
	var begun, lasting, over, wrong []string
	repeat := false
	for _, f := range found {
		c := w.st.Conditions[f.Key]
		if c == nil {
			c = &condition{}
			w.st.Conditions[f.Key] = c
		}
		switch f.Status {
		case ok:
			c.Fails = 0
			c.OKs++
			if c.Alerted && c.OKs >= recoverAfter {
				over = append(over, fmt.Sprintf("%s. It began %s and lasted %s.", f.Text, w.clock(c.Since), age(now.Sub(c.Since))))
				*c = condition{}
			} else if c.Alerted {
				lasting = append(lasting, w.line(c))
			}
		case failed:
			c.OKs = 0
			if c.Fails++; c.Fails == 1 && !c.Alerted {
				c.Since = now
			}
			c.Text = f.Text
			wrong = append(wrong, w.line(c))
			switch {
			case !c.Alerted && c.Fails >= w.cfg.FailAfter:
				c.Alerted, c.AlertedAt = true, now
				begun = append(begun, w.line(c))
			case c.Alerted:
				lasting = append(lasting, w.line(c))
				repeat = repeat || now.Sub(c.AlertedAt) >= time.Duration(w.cfg.RepeatEvery)
			}
		}
	}
	w.forget()

	switch {
	case len(begun) > 0:
		w.queue("alert", headline(begun, "problems"), sections("", begun, "Still wrong:", lasting), false)
	case len(over) > 0 && len(lasting) == 0:
		w.queue("recovered", "Back to normal", sections("", over, "", nil), false)
	case len(over) > 0:
		w.queue("recovered", "Partly back to normal", sections("", over, "Still wrong:", lasting), false)
	case repeat:
		w.queue("alert", "Still wrong: "+headline(lasting, "problems"), sections("", lasting, "", nil), true)
	}
	if len(begun) > 0 && len(over) > 0 {
		w.queue("recovered", "Partly back to normal", sections("", over, "", nil), false)
	}
	if len(begun) > 0 || repeat {
		for _, c := range w.st.Conditions {
			if c.Alerted {
				c.AlertedAt = now
			}
		}
	}
	w.daily(now, wrong)
}

// daily shows once a day that the watchdog itself is alive: people should miss this message when it does not come.
func (w *Watchdog) daily(now time.Time, wrong []string) {
	local := now.In(w.cfg.loc)
	today := local.Format(time.DateOnly)
	due := w.cfg.DailyAt != "off" && local.Format("15:04") >= w.cfg.DailyAt
	first := w.st.LastDaily == ""
	if !first && (!due || w.st.LastDaily == today) {
		return
	}
	title := "The watchdog is running"
	if first {
		title = "The watchdog has started"
	}
	text := "Everything it checks is working."
	if len(wrong) > 0 {
		text = sections("Wrong at this moment:", wrong, "", nil)
	}
	if w.cfg.DailyAt != "off" {
		text += "\n\nThis message comes every day at " + w.cfg.DailyAt + ". If it does not, check the watchdog."
	}
	w.queue("daily", title, text, false)
	if w.st.LastDaily = today; !due {
		w.st.LastDaily = "started"
	}
}

func (w *Watchdog) line(c *condition) string { return c.Text + " (since " + w.clock(c.Since) + ")" }

func (w *Watchdog) clock(t time.Time) string {
	return t.In(w.cfg.loc).Format("2 Jan 15:04 MST")
}

func headline(lines []string, many string) string {
	if len(lines) == 1 {
		return lines[0][:strings.LastIndex(lines[0], " (since ")]
	}
	return fmt.Sprintf("%d %s", len(lines), many)
}

func sections(head string, a []string, second string, b []string) string {
	var s strings.Builder
	part := func(h string, lines []string) {
		if len(lines) == 0 {
			return
		}
		if s.Len() > 0 {
			s.WriteString("\n")
		}
		if h != "" {
			s.WriteString(h + "\n")
		}
		for _, l := range lines {
			s.WriteString("- " + l + "\n")
		}
	}
	part(head, a)
	part(second, b)
	return strings.TrimRight(s.String(), "\n")
}

// forget drops what the configuration no longer has.
func (w *Watchdog) forget() {
	known := map[string]bool{}
	for _, k := range w.cfg.Checks {
		known[k.ID] = true
	}
	for _, n := range w.cfg.Notify {
		known["@"+n.ID] = true
	}
	maps.DeleteFunc(w.st.Conditions, func(key string, _ *condition) bool {
		id, _, _ := strings.Cut(key, "/")
		return !known[id]
	})
	maps.DeleteFunc(w.st.Queue, func(id string, _ []Message) bool { return !known["@"+id] })
}

func (w *Watchdog) message(kind, title, text string) Message {
	return Message{Kind: kind, Site: w.cfg.Name, Title: w.cfg.Name + ": " + title, Text: text, At: w.now().In(w.cfg.loc)}
}

func (w *Watchdog) queue(kind, title, text string, onlyIfEmpty bool) {
	m := w.message(kind, title, text)
	slog.Info("message", "kind", kind, "title", title)
	for _, n := range w.cfg.Notify {
		q := w.st.Queue[n.ID]
		if onlyIfEmpty && len(q) > 0 {
			continue
		}
		q = append(q, m)
		w.st.Queue[n.ID] = q[max(0, len(q)-maxQueue):]
	}
}

// deliver sends what is waiting. What is not accepted stays for the next round, in order.
func (w *Watchdog) deliver(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	left := make([][]Message, len(w.cfg.Notify))
	var wg sync.WaitGroup
	for i, n := range w.cfg.Notify {
		q := w.st.Queue[n.ID]
		wg.Go(func() {
			for len(q) > 0 {
				if err := w.cfg.send(ctx, n, q[0]); err != nil {
					slog.Warn("message not sent", "notify", n.ID, "waiting", len(q), "err", err)
					break
				}
				q = q[1:]
			}
			left[i] = q
		})
	}
	wg.Wait()
	for i, n := range w.cfg.Notify {
		w.st.Queue[n.ID] = left[i]
	}
}

// ping tells the outside that this watchdog is alive and able to tell people. It stays silent while no message gets
// out, so that whoever listens raises the alarm instead.
func (w *Watchdog) ping(ctx context.Context) {
	p := w.cfg.Ping
	if p == nil || w.mute() {
		return
	}
	code, _, _, err := w.cfg.get(ctx, w.cfg.client, p.URL, p.Token)
	if err == nil && code >= 300 {
		err = fmt.Errorf("HTTP %d", code)
	}
	if err != nil {
		slog.Warn("ping not accepted", "err", err)
	}
}

func (w *Watchdog) mute() bool {
	for _, n := range w.cfg.Notify {
		if len(w.st.Queue[n.ID]) == 0 {
			return false
		}
	}
	return true
}

func (w *Watchdog) save() {
	if w.path == "" {
		return
	}
	b, err := json.Marshal(w.st)
	if err == nil {
		tmp := w.path + ".tmp"
		if err = os.WriteFile(tmp, b, 0o600); err == nil {
			err = os.Rename(tmp, w.path)
		}
	}
	if err != nil {
		slog.Error("state not saved", "err", err)
	}
}

// Handler receives beats at /beat/<check id>, and answers /healthz while rounds are being finished.
func (w *Watchdog) Handler() http.Handler {
	tokens := map[string]string{}
	for _, k := range w.cfg.Checks {
		if k.Kind == "beat" {
			tokens[k.ID] = k.Token
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/beat/{id}", func(rw http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		given, bearer := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		want, known := tokens[id]
		if !known || !bearer || subtle.ConstantTimeCompare([]byte(given), []byte(want)) != 1 {
			http.Error(rw, "unknown beat or wrong token", http.StatusUnauthorized)
			return
		}
		w.mu.Lock()
		w.beats[id] = w.now()
		w.mu.Unlock()
		rw.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("GET /healthz", func(rw http.ResponseWriter, _ *http.Request) {
		w.mu.Lock()
		late := w.now().Sub(w.finished) > time.Duration(w.cfg.Every)+5*time.Minute
		w.mu.Unlock()
		if late {
			http.Error(rw, "no round finished lately", http.StatusServiceUnavailable)
			return
		}
		_, _ = rw.Write([]byte("ok\n"))
	})
	return mux
}

// Check looks once and sends nothing. It reports whether nothing is wrong.
func (w *Watchdog) Check(ctx context.Context, print func(string)) bool {
	good := true
	for _, f := range w.look(ctx) {
		switch f.Status {
		case ok:
			print("ok       " + f.Text)
		case failed:
			good = false
			print("WRONG    " + f.Text)
		case unknown:
			print("unknown  " + f.Key)
		}
	}
	return good
}

// Test sends one message through every way there is.
func (w *Watchdog) Test(ctx context.Context, print func(string)) bool {
	good := true
	m := w.message("test", "Test message from the watchdog", "If you can read this, the watchdog can reach you.")
	for _, n := range w.cfg.Notify {
		if err := w.cfg.send(ctx, n, m); err != nil {
			good = false
			print("FAILED   " + n.ID + ": " + err.Error())
			continue
		}
		print("sent     " + n.ID)
	}
	return good
}
