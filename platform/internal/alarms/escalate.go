package alarms

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

type PageRequest struct {
	Title    string   `json:"title"`
	Text     string   `json:"text"`
	Emails   []string `json:"emails"`
	Channels []string `json:"channels"`
	Ref      string   `json:"ref"`
}

type PageResult struct {
	BroadcastID string
	Unmatched   []string
}

// Pager delivers a page to people by email.
type Pager interface {
	Page(ctx context.Context, p PageRequest) (PageResult, error)
}

// errNoContact: no Broadcast contact has the person's email.
var errNoContact = errors.New("no Broadcast contact has this email")

// HTTPPager pages through Broadcast's internal pages, as the service's own principal.
type HTTPPager struct {
	URL       string
	TokenFile string
	Token     string
	HTTP      *http.Client
}

func readToken(file, fallback string) (string, error) {
	if file == "" {
		return fallback, nil
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

func (p *HTTPPager) do(ctx context.Context, method, path string, in []byte) ([]byte, error) {
	tok, err := readToken(p.TokenFile, p.Token)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(p.URL, "/")+path, bytes.NewReader(in))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	hc := p.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		var e struct{ Error, Code string }
		_ = json.Unmarshal(body, &e)
		if e.Code == apierr.BroadcastNoMatchingContact.String() {
			return nil, errNoContact
		}
		return nil, fmt.Errorf("broadcast: %d %s", res.StatusCode, e.Error)
	}
	return body, nil
}

func (p *HTTPPager) Page(ctx context.Context, in PageRequest) (PageResult, error) {
	raw, _ := json.Marshal(in)
	body, err := p.do(ctx, http.MethodPost, "/v1/pages", raw)
	if err != nil {
		return PageResult{}, err
	}
	var out struct {
		ID   string `json:"id"`
		Page struct {
			Unmatched []string `json:"unmatched"`
		} `json:"page"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return PageResult{}, err
	}
	return PageResult{BroadcastID: out.ID, Unmatched: out.Page.Unmatched}, nil
}

type pageJob struct {
	alarmID string
	level   int
	req     PageRequest
}

// Tick brings shelving and escalation up to date: expired shelves end, and each raised, routed, unshelved alarm
// whose next ladder level is due pages that level's person. A level is claimed in the transaction before the page
// is sent, so replicas never page twice; the outcome is recorded afterwards.
func (s *Service) Tick(ctx context.Context) error {
	now := s.now()
	var jobs []pageJob
	err := s.Store.Write(ctx, func(t tx) error {
		teams := map[string]*Team{}
		var open []Alarm
		t.List(kAlarms, docstore.Query{Where: map[string]string{"open": "1"}}, &open)
		for _, a := range open {
			changed := false
			if a.Shelf != nil && !a.Shelf.Until.After(now) {
				a.Shelf, a.EscalateFrom, changed = nil, now, true
				a.log(Entry{At: now, Kind: "unshelved", By: "system", Note: "the shelving expired"})
			}
			if job, ok := s.escalate(t, &a, now, teams); ok {
				changed = true
				if job != nil {
					jobs = append(jobs, *job)
				}
			}
			if changed {
				a.UpdatedAt = now
				t.Put(kAlarms, a.ID, &a)
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	for _, j := range jobs {
		s.deliver(ctx, j)
	}
	return s.runDrills(ctx)
}

func (s *Service) escalate(t tx, a *Alarm, now time.Time, teams map[string]*Team) (*pageJob, bool) {
	if a.State != "raised" || !a.Notify || a.TeamID == "" || a.shelved(now) {
		return nil, false
	}
	tm, ok := teams[a.TeamID]
	if !ok {
		var x Team
		if t.Get(kTeams, a.TeamID, &x) {
			tm = &x
		}
		teams[a.TeamID] = tm
	}
	if tm == nil || len(a.Steps) >= len(tm.Escalation) {
		return nil, false
	}
	level := len(a.Steps)
	lv := tm.Escalation[level]
	if now.Before(a.EscalateFrom.Add(time.Duration(lv.AfterMinutes * float64(time.Minute)))) {
		return nil, false
	}
	email := dutyAt(tm, teamOverrides(t, tm.ID), now).target(lv.Target, tm)
	st := Step{Level: level, Target: lv.Target, Email: email, At: now, Status: "sending"}
	if email == "" {
		st.Status, st.Detail = "no_one", "nobody holds this role"
	}
	a.Steps = append(a.Steps, st)
	kind := "paging"
	if level > 0 {
		kind = "escalated"
	}
	a.log(Entry{At: now, Kind: kind, By: "escalation", Email: email, Level: ptr(level), Note: lv.Target})
	if email == "" {
		return nil, true
	}
	a.Assignee = email
	link := strings.TrimRight(s.ConsoleURL, "/") + "/alarms/a/" + a.ID
	text := a.Detail
	if text == "" {
		text = a.Title
	}
	if len([]rune(text)) > 600 {
		text = string([]rune(text)[:600]) + "…"
	}
	text += "\n" + strings.ToUpper(a.Severity) + " · " + a.Source
	if level > 0 {
		text += fmt.Sprintf(" · escalated to level %d (%s): not acknowledged", level+1, lv.Target)
	}
	if s.ConsoleURL != "" {
		text += "\nAcknowledge: " + link
	}
	channels := tm.Channels
	if len(channels) == 0 {
		channels = []string{"email"}
	}
	title := "[" + strings.ToUpper(a.Severity) + "] " + a.Title
	if a.Drill != nil {
		title = "[DRILL] " + strings.ToUpper(a.Severity) + " test alarm"
	}
	if len([]rune(title)) > 200 {
		title = string([]rune(title)[:199]) + "…"
	}
	return &pageJob{alarmID: a.ID, level: level, req: PageRequest{Title: title, Text: text, Emails: []string{email}, Channels: channels, Ref: nameOf("alarm", a.ID)}}, true
}

func (s *Service) deliver(ctx context.Context, j pageJob) {
	status, detail, bid := "sent", "", ""
	if s.Pager == nil {
		status, detail = "failed", "no pager is configured"
	} else {
		res, err := s.Pager.Page(ctx, j.req)
		switch {
		case errors.Is(err, errNoContact):
			status, detail = "no_contact", err.Error()
		case err != nil:
			status, detail = "failed", err.Error()
		case slices.Contains(res.Unmatched, j.req.Emails[0]):
			status, detail, bid = "no_contact", errNoContact.Error(), res.BroadcastID
		default:
			bid = res.BroadcastID
		}
	}
	if status != "sent" {
		slog.Warn("alarms: page not sent", "alarm", j.alarmID, "level", j.level, "status", status, "detail", detail)
	}
	now := s.now()
	err := s.Store.Write(ctx, func(t tx) error {
		var a Alarm
		if !t.Get(kAlarms, j.alarmID, &a) || j.level >= len(a.Steps) {
			return nil
		}
		st := &a.Steps[j.level]
		st.Status, st.Detail, st.BroadcastID = status, detail, bid
		kind := "paged"
		if status != "sent" {
			kind = "page_failed"
		}
		note := bid
		if detail != "" {
			note = detail
		}
		a.log(Entry{At: now, Kind: kind, By: "broadcast", Email: st.Email, Level: ptr(j.level), Note: note})
		t.Put(kAlarms, a.ID, &a)
		return nil
	})
	if err != nil {
		slog.Error("alarms: recording a page", "alarm", j.alarmID, "err", err)
	}
}

// RunJobs runs the escalation tick until ctx ends.
func (s *Service) RunJobs(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if err := s.Tick(ctx); err != nil && ctx.Err() == nil {
			slog.Error("alarms: tick", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
