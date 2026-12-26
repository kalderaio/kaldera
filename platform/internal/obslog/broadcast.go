package obslog

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

// Broadcast is what publishing needs from the Broadcast service: one broadcast per signed report, to the groups the
// settings name. obslog drafts, submits and sends as its own principal; when Broadcast's policy wants an approval
// for the priority, it is given with the token of the person who publishes, so Broadcast's own rule and audit hold.
type Broadcast interface {
	Create(ctx context.Context, in map[string]any) (string, error)
	Submit(ctx context.Context, id string) (bool, error)
	Approve(ctx context.Context, token, id string) error
	Send(ctx context.Context, id string) error
	Retry(ctx context.Context, id string) error
	Status(ctx context.Context, id string) (string, error)
	Recipients(ctx context.Context, id string) ([]BroadcastRecipient, error)
}

type BroadcastRecipient struct {
	ContactID string `json:"contact_id"`
	Channel   string `json:"channel"`
	Status    string `json:"status"`
	Reason    string `json:"reason"`
}

type BroadcastError struct {
	Status int
	Code   string
	Msg    string
}

func (e *BroadcastError) Error() string { return fmt.Sprintf("broadcast: %d %s", e.Status, e.Msg) }

var ErrApprovalNeeded = errors.New("broadcast: approval needed")

// HTTPBroadcast calls Broadcast's API with the service's own token, read from TokenFile on every call when set.
type HTTPBroadcast struct {
	URL       string
	Token     string
	TokenFile string
	HTTP      *http.Client
}

func (b *HTTPBroadcast) do(ctx context.Context, token, method, path string, body, out any) error {
	if token == "" {
		token = b.Token
		if b.TokenFile != "" {
			raw, err := os.ReadFile(b.TokenFile)
			if err != nil {
				return err
			}
			token = strings.TrimSpace(string(raw))
		}
	}
	var r io.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		r = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(b.URL, "/")+path, r)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	c := b.HTTP
	if c == nil {
		c = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := c.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 300 {
		var e struct{ Error, Code string }
		_ = json.Unmarshal(raw, &e)
		if e.Error == "" {
			e.Error = res.Status
		}
		return &BroadcastError{res.StatusCode, e.Code, e.Error}
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

func esc(id string) string { return url.PathEscape(id) }

func (b *HTTPBroadcast) Create(ctx context.Context, in map[string]any) (string, error) {
	var out struct{ ID string }
	err := b.do(ctx, "", "POST", "/v1/broadcasts", in, &out)
	return out.ID, err
}

func (b *HTTPBroadcast) Submit(ctx context.Context, id string) (bool, error) {
	err := b.do(ctx, "", "POST", "/v1/broadcasts/"+esc(id)+"/submit", map[string]any{}, nil)
	var be *BroadcastError
	if errors.As(err, &be) && be.Status == http.StatusConflict && be.Code != apierr.BroadcastNotReady.String() {
		return false, nil
	}
	return err == nil, err
}

func (b *HTTPBroadcast) Approve(ctx context.Context, token, id string) error {
	return b.do(ctx, token, "POST", "/v1/broadcasts/"+esc(id)+"/approve", map[string]any{"comment": "Approved with the signed periodic report"}, nil)
}

func (b *HTTPBroadcast) Send(ctx context.Context, id string) error {
	err := b.do(ctx, "", "POST", "/v1/broadcasts/"+esc(id)+"/send", map[string]any{}, nil)
	var be *BroadcastError
	if errors.As(err, &be) && be.Code == apierr.BroadcastApprovalRequired.String() {
		return ErrApprovalNeeded
	}
	return err
}

func (b *HTTPBroadcast) Retry(ctx context.Context, id string) error {
	return b.do(ctx, "", "POST", "/v1/broadcasts/"+esc(id)+"/retry", map[string]any{}, nil)
}

func (b *HTTPBroadcast) Status(ctx context.Context, id string) (string, error) {
	var out struct{ Status string }
	err := b.do(ctx, "", "GET", "/v1/broadcasts/"+esc(id), nil, &out)
	return out.Status, err
}

func (b *HTTPBroadcast) Recipients(ctx context.Context, id string) ([]BroadcastRecipient, error) {
	var out struct{ Recipients []BroadcastRecipient }
	err := b.do(ctx, "", "GET", "/v1/broadcasts/"+esc(id)+"/recipients", nil, &out)
	return out.Recipients, err
}

func (s *Service) publishReport(c *call) {
	var r *Report
	var groups []string
	var priority string
	c.write(func(t tx) {
		r = mustReport(t, c.Path("id"))
		if r.Status != "signed" {
			api.Refuse(apierr.ObslogNotSigned, "only a signed report can be published")
		}
		if p, ok := getPublication(t, r.ID); ok {
			api.Refuse(apierr.ObslogAlreadyPublished, "the report was published by %s: retry its delivery instead", p.PublishedBy)
		}
		set := getSettings(t)
		if len(set.BroadcastGroups) == 0 {
			api.Refuse(apierr.ObslogNoBroadcastGroups, "no Broadcast groups to publish to: choose them in the settings")
		}
		groups, priority = set.BroadcastGroups, set.BroadcastPriority
		p := &Publication{ReportID: r.ID, Status: "pending", Groups: groups, PublishedBy: c.Actor, PublishedAt: c.Now, UpdatedAt: c.Now, Events: []DeliveryEvent{}}
		t.Put(kPublications, r.ID, p)
		c.history(t, r.ID, "published", strings.Join(groups, ", "))
	})
	c.Audit("publish report", nameOf("periodic_report", r.ID), "groups", groups)
	c.deliver(r, priority)
	c.read(func(t tx) { c.Reply(200, reportView(t, r, true)) })
}

func (s *Service) retryPublication(c *call) {
	var r *Report
	var priority string
	c.read(func(t tx) {
		r = mustReport(t, c.Path("id"))
		p, ok := getPublication(t, r.ID)
		if !ok {
			api.Refuse(apierr.ObslogNotPublished, "the report has not been published")
		}
		if !p.Retryable {
			api.Refuse(apierr.ObslogNothingToRetry, "the publication is %s: nothing to retry", p.Status)
		}
		priority = getSettings(t).BroadcastPriority
	})
	c.Audit("retry publication", nameOf("periodic_report", r.ID))
	c.deliver(r, priority)
	c.read(func(t tx) { c.Reply(200, reportView(t, r, true)) })
}

// deliver hands the report to Broadcast outside any transaction and records what happened.
func (c *call) deliver(r *Report, priority string) {
	var p *Publication
	c.read(func(t tx) { p, _ = getPublication(t, r.ID) })
	if p == nil {
		return
	}
	status, reason := c.sendBroadcast(r, p, priority)
	retryable := status == "failed" || status == "awaiting_approval"
	c.write(func(t tx) {
		cur, ok := getPublication(t, r.ID)
		if !ok {
			return
		}
		cur.BroadcastID, cur.Status, cur.Reason, cur.Retryable, cur.UpdatedAt = p.BroadcastID, status, reason, retryable, c.Now
		cur.Events = append(cur.Events, DeliveryEvent{At: c.Now, Status: status, Detail: reason})
		t.Put(kPublications, r.ID, cur)
	})
}

func (c *call) sendBroadcast(r *Report, p *Publication, priority string) (string, string) {
	bc := c.s.Broadcast
	if bc == nil {
		return "failed", "broadcast_unavailable"
	}
	ctx := c.Ctx()
	bid := str(p.BroadcastID)
	status := ""
	if bid != "" {
		status, _ = bc.Status(ctx, bid)
	}
	switch status {
	case "", "draft", "cancelled", "failed", "rejected":
		id, err := bc.Create(ctx, broadcastInput(r, p.Groups, priority))
		if err != nil {
			return "failed", "broadcast_refused: " + err.Error()
		}
		bid, status = id, "draft"
		p.BroadcastID = &bid
	}
	if status == "draft" {
		submitted, err := bc.Submit(ctx, bid)
		if err != nil {
			return "failed", "broadcast_refused: " + err.Error()
		}
		if submitted {
			status = "pending_approval"
		}
	}
	if status == "pending_approval" {
		if err := bc.Approve(ctx, c.Token.Token, bid); err != nil {
			return "awaiting_approval", "broadcast_approval"
		}
	}
	if status == "sent" || status == "sending" {
		_ = bc.Retry(ctx, bid)
		return "sent", ""
	}
	if err := bc.Send(ctx, bid); errors.Is(err, ErrApprovalNeeded) {
		return "awaiting_approval", "broadcast_approval"
	} else if err != nil {
		return "failed", "broadcast_refused: " + err.Error()
	}
	return "sent", ""
}

func (s *Service) deliveries(c *call) {
	var p *Publication
	c.read(func(t tx) {
		mustReport(t, c.Path("id"))
		p, _ = getPublication(t, c.Path("id"))
	})
	recipients := []BroadcastRecipient{}
	broadcastStatus := ""
	if p != nil && p.BroadcastID != nil && s.Broadcast != nil {
		broadcastStatus, _ = s.Broadcast.Status(c.Ctx(), *p.BroadcastID)
		if rs, err := s.Broadcast.Recipients(c.Ctx(), *p.BroadcastID); err == nil {
			recipients = append(recipients, rs...)
			totals := DeliveryTotals{Total: len(rs)}
			for _, x := range rs {
				switch x.Status {
				case "delivered", "read":
					totals.Delivered++
				case "failed", "cancelled":
					totals.Failed++
				default:
					totals.Pending++
				}
			}
			if totals != p.Totals {
				c.write(func(t tx) {
					if cur, ok := getPublication(t, p.ReportID); ok {
						cur.Totals = totals
						t.Put(kPublications, cur.ReportID, cur)
						p = cur
					}
				})
			}
		}
	}
	c.Reply(200, map[string]any{"publication": p, "recipients": recipients, "broadcast_status": broadcastStatus})
}

var kindTitle = map[string][2]string{
	"six_hourly": {"6-hourly report", "Laporan 6 jam"},
	"daily":      {"Daily report", "Laporan harian"},
	"weekly":     {"Weekly report", "Laporan mingguan"},
	"monthly":    {"Monthly evaluation", "Evaluasi bulanan"},
}

// broadcastInput is the signed report as a Broadcast email, in English and Indonesian; the narrative is as written.
func broadcastInput(r *Report, groups []string, priority string) map[string]any {
	en, id := reportText(r, 0), reportText(r, 1)
	return map[string]any{
		"title": reportTitle(r, 0), "priority": priority, "cap": nil,
		"audience": map[string]any{"groups": groups, "organisations": []string{}, "contacts": []string{}, "exclude": []string{}},
		"channels": []string{"email"}, "fallback_sms": false, "template_id": nil, "language_mode": "auto",
		"content": []map[string]any{
			{"language": "id", "email_subject": reportTitle(r, 1), "email_body": id, "whatsapp_body": "", "sms_body": "", "telegram_body": ""},
			{"language": "en", "email_subject": reportTitle(r, 0), "email_body": en, "whatsapp_body": "", "sms_body": "", "telegram_body": ""},
		},
		"variables": map[string]string{}, "request_ack": false, "scheduled_at": nil, "timezone": r.Timezone,
	}
}

func reportTitle(r *Report, lang int) string {
	loc, err := time.LoadLocation(r.Timezone)
	if err != nil {
		loc = time.UTC
	}
	title := fmt.Sprintf("%s %s %s", r.VolcanoName, kindTitle[r.Kind][lang], periodLabel(r, loc))
	if r.Corrects != nil {
		title += [2]string{" (correction)", " (koreksi)"}[lang]
	}
	return title
}

func periodLabel(r *Report, loc *time.Location) string {
	s, e := r.PeriodStart.In(loc), r.PeriodEnd.In(loc)
	switch r.Kind {
	case "six_hourly":
		return s.Format("2006-01-02 15:04") + "–" + e.Format("15:04 MST")
	case "daily":
		return s.Format("2006-01-02")
	case "monthly":
		return s.Format("2006-01")
	}
	return s.Format("2006-01-02") + "–" + e.Add(-time.Second).Format("2006-01-02")
}

// reportText is the plain text of a signed report: the period, the level, the figures and the narrative.
func reportText(r *Report, lang int) string {
	l := func(en, id string) string { return [2]string{en, id}[lang] }
	var b strings.Builder
	fmt.Fprintln(&b, reportTitle(r, lang))
	fmt.Fprintln(&b, strings.Repeat("=", 60))
	if r.Corrects != nil {
		fmt.Fprintf(&b, "%s %s: %s\n\n", l("Corrects report", "Mengoreksi laporan"), *r.Corrects, r.CorrectionNote)
	}
	if d := r.Data; d != nil {
		if d.Level.AtEnd != nil {
			fmt.Fprintf(&b, "%s: %s\n", l("Alert level", "Tingkat aktivitas"), strings.ToUpper(*d.Level.AtEnd))
		}
		if d.Seismicity.Status == "ok" {
			fmt.Fprintf(&b, "%s: %d", l("Earthquakes", "Gempa"), d.Seismicity.Events)
			types := make([]string, 0, len(d.Seismicity.Totals))
			for k := range d.Seismicity.Totals {
				types = append(types, k)
			}
			sort.Strings(types)
			var parts []string
			for _, k := range types {
				if n := d.Seismicity.Totals[k]; n > 0 {
					parts = append(parts, fmt.Sprintf("%s %d", k, n))
				}
			}
			if len(parts) > 0 {
				fmt.Fprintf(&b, " (%s)", strings.Join(parts, ", "))
			}
			fmt.Fprintln(&b)
		}
		o := d.Observations
		fmt.Fprintf(&b, "%s: %d\n", l("Visual observations", "Pengamatan visual"), o.Entries)
		var maxPlume *float64
		events := 0
		for i := range o.PlumeHeightM {
			if h := o.PlumeHeightM[i]; h != nil && (maxPlume == nil || *h > *maxPlume) {
				maxPlume = h
			}
			events += o.Events[i]
		}
		if maxPlume != nil {
			fmt.Fprintf(&b, "%s: %.0f m\n", l("Highest plume above the summit", "Tinggi kolom maksimum dari puncak"), *maxPlume)
		}
		if events > 0 {
			fmt.Fprintf(&b, "%s: %d", l("Avalanches and rockfalls seen", "Guguran teramati"), events)
			if o.MaxRunoutM != nil {
				fmt.Fprintf(&b, ", %s %.0f m", l("longest run-out", "jarak luncur maksimum"), *o.MaxRunoutM)
			}
			fmt.Fprintln(&b)
		}
		if n := len(d.Lahar.FlowEvents); n > 0 {
			fmt.Fprintf(&b, "%s: %d\n", l("Flow detections in the rivers", "Deteksi aliran di sungai"), n)
		}
		if n := len(d.Aviation.Notices); n > 0 {
			fmt.Fprintf(&b, "%s: %d\n", l("Aviation notices sent", "VONA terkirim"), n)
		}
	}
	if r.Document != nil {
		fmt.Fprintf(&b, "\n%s\n", r.Document.text())
	} else {
		fmt.Fprintf(&b, "\n%s\n%s\n", l("NARRATIVE", "NARASI"), strings.TrimSpace(r.Narrative))
	}
	if strings.TrimSpace(r.Recommendations) != "" {
		fmt.Fprintf(&b, "\n%s\n%s\n", l("RECOMMENDATIONS", "REKOMENDASI"), strings.TrimSpace(r.Recommendations))
	}
	if r.SignedAt != nil {
		fmt.Fprintf(&b, "\n%s %s, %s %s (%s)\n", l("Written by", "Ditulis oleh"), r.CreatedBy, l("signed by", "ditandatangani oleh"), r.SignedBy,
			r.SignedAt.UTC().Format("2006-01-02 15:04 UTC"))
	}
	return b.String()
}
