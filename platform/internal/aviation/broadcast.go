package aviation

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
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

// Broadcast is what the service needs from the Broadcast service to send a notice's email: one broadcast per
// notice, to the Broadcast contacts the recipients are linked to or whose address matches. The service drafts,
// submits and sends as its own principal; Broadcast's approval, when its policy asks for one, is given with the
// token of the person who approved or sent the notice, so Broadcast's two-person rule and audit hold.
type Broadcast interface {
	Contacts(ctx context.Context) ([]Contact, error)
	Create(ctx context.Context, in map[string]any) (string, error)
	// Submit asks for Broadcast's approval; false when the broadcast's priority needs none.
	Submit(ctx context.Context, id string) (bool, error)
	Approve(ctx context.Context, token, id string) error
	// Send returns ErrApprovalNeeded when Broadcast wants an approval first.
	Send(ctx context.Context, id string) error
	Retry(ctx context.Context, id string) error
	Status(ctx context.Context, id string) (string, error)
	Recipients(ctx context.Context, id string) ([]BroadcastRecipient, []BroadcastExclusion, error)
}

type Contact struct {
	ID          string `json:"id"`
	DisplayName string `json:"display_name"`
	Emails      []struct {
		Address string `json:"address"`
	} `json:"emails"`
}

type BroadcastRecipient struct {
	ContactID string          `json:"contact_id"`
	Channel   string          `json:"channel"`
	Status    string          `json:"status"`
	Reason    string          `json:"reason"`
	Retryable bool            `json:"retryable"`
	UpdatedAt *time.Time      `json:"updated_at"`
	Events    []DeliveryEvent `json:"events"`
}

type BroadcastExclusion struct {
	ContactID string `json:"contact_id"`
	Channel   string `json:"channel"`
	Reason    string `json:"reason"`
}

// BroadcastError is a refusal from Broadcast, with its status and message.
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

func (b *HTTPBroadcast) token() (string, error) {
	if b.TokenFile == "" {
		return b.Token, nil
	}
	raw, err := os.ReadFile(b.TokenFile)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

func (b *HTTPBroadcast) do(ctx context.Context, token, method, path string, body, out any) error {
	if token == "" {
		t, err := b.token()
		if err != nil {
			return err
		}
		token = t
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

func (b *HTTPBroadcast) Contacts(ctx context.Context) ([]Contact, error) {
	var out struct{ Contacts []Contact }
	err := b.do(ctx, "", "GET", "/v1/contacts", nil, &out)
	return out.Contacts, err
}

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
	return b.do(ctx, token, "POST", "/v1/broadcasts/"+esc(id)+"/approve", map[string]any{"comment": "Approved with the aviation notice"}, nil)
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

func (b *HTTPBroadcast) Recipients(ctx context.Context, id string) ([]BroadcastRecipient, []BroadcastExclusion, error) {
	var out struct {
		Recipients []BroadcastRecipient
		Excluded   []BroadcastExclusion
	}
	err := b.do(ctx, "", "GET", "/v1/broadcasts/"+esc(id)+"/recipients", nil, &out)
	return out.Recipients, out.Excluded, err
}

var capSeverity = map[string]string{"red": "extreme", "orange": "severe", "yellow": "moderate", "green": "minor"}

// broadcastInput is the notice as a Broadcast email: the subject line and the bulletin, unchanged.
func broadcastInput(n *Notice, contactIDs []string, s *Settings, now time.Time) map[string]any {
	expires := now.Add(24 * time.Hour)
	if n.NextKind == "by" && n.NextAt != nil && n.NextAt.After(now.Add(time.Hour)) {
		expires = *n.NextAt
	}
	var capIn any
	if s.BroadcastPriority == "warning" || s.BroadcastPriority == "emergency" {
		sev := capSeverity[n.CurrentCode]
		if sev == "" {
			sev = "unknown"
		}
		urgency, certainty := "expected", "likely"
		if reportsEruption(n.Activity) {
			urgency, certainty = "immediate", "observed"
		}
		area := strings.TrimSpace(n.Area)
		if area == "" {
			area = "-"
		}
		capIn = map[string]any{"event": "Volcano Observatory Notice for Aviation", "severity": sev, "urgency": urgency, "certainty": certainty,
			"area": area, "expires": expires.UTC().Format(time.RFC3339), "instruction": ""}
	}
	return map[string]any{
		"title": str(n.Subject), "priority": s.BroadcastPriority, "cap": capIn,
		"audience": map[string]any{"groups": []string{}, "organisations": []string{}, "contacts": contactIDs, "exclude": []string{}},
		"channels": []string{"email"}, "fallback_sms": false, "template_id": nil, "language_mode": "en",
		"content":   []map[string]any{{"language": "en", "email_subject": str(n.Subject), "email_body": str(n.Text), "whatsapp_body": "", "sms_body": "", "telegram_body": ""}},
		"variables": map[string]string{}, "request_ack": false, "scheduled_at": nil, "timezone": "UTC",
	}
}

// matchContacts finds each email recipient's Broadcast contact: the linked one, else the first whose address matches.
func matchContacts(rs map[string]*Recipient, contacts []Contact) map[string]string {
	byEmail, ids := map[string]string{}, map[string]bool{}
	for _, c := range contacts {
		ids[c.ID] = true
		for _, e := range c.Emails {
			k := strings.ToLower(e.Address)
			if _, ok := byEmail[k]; !ok {
				byEmail[k] = c.ID
			}
		}
	}
	out := map[string]string{}
	for id, r := range rs {
		if r.BroadcastContactID != nil && ids[*r.BroadcastContactID] {
			out[id] = *r.BroadcastContactID
		} else if cid, ok := byEmail[strings.ToLower(r.Address)]; ok {
			out[id] = cid
		}
	}
	return out
}

func (d *Delivery) set(status, reason string, retryable bool, at time.Time) {
	d.Status, d.Reason, d.Retryable, d.UpdatedAt = status, reason, retryable, &at
	d.Events = append(d.Events, DeliveryEvent{At: at, Status: status, Detail: reason})
}

// sendEmail hands the email deliveries that are not yet through to Broadcast, and records what happened to each.
func (c *call) sendEmail(n *Notice, rows []*Delivery, recipients map[string]*Recipient, s *Settings) {
	var emails []*Delivery
	for _, d := range rows {
		if d.Channel == "email" && d.Status != "delivered" && d.Status != "read" {
			emails = append(emails, d)
		}
	}
	if len(emails) == 0 {
		return
	}
	failAll := func(ds []*Delivery, reason string) {
		for _, d := range ds {
			d.set("failed", reason, true, c.Now)
		}
	}
	bc := c.s.Broadcast
	if bc == nil {
		failAll(emails, "broadcast_unavailable")
		return
	}
	ctx := c.Ctx()
	contacts, err := bc.Contacts(ctx)
	if err != nil {
		failAll(emails, "broadcast_unavailable: "+err.Error())
		return
	}
	match := matchContacts(recipients, contacts)
	var reachable []*Delivery
	var ids []string
	seen := map[string]bool{}
	bid := ""
	for _, d := range emails {
		cid, ok := match[d.RecipientID]
		if !ok {
			d.ContactID = nil
			d.set("failed", "no_contact", true, c.Now)
			continue
		}
		d.ContactID = &cid
		reachable = append(reachable, d)
		if !seen[cid] {
			seen[cid] = true
			ids = append(ids, cid)
		}
		if d.BroadcastID != nil && bid == "" {
			bid = *d.BroadcastID
		}
	}
	if len(reachable) == 0 {
		return
	}
	pending := func(reason string) {
		for _, d := range reachable {
			d.BroadcastID = &bid
			d.set("pending", reason, true, c.Now)
		}
	}
	err = func() error {
		status := ""
		if bid != "" {
			status, _ = bc.Status(ctx, bid)
		}
		switch status {
		case "", "draft", "cancelled", "failed", "rejected":
			id, err := bc.Create(ctx, broadcastInput(n, ids, s, c.Now))
			if err != nil {
				return err
			}
			bid, status = id, "draft"
		}
		if status == "draft" {
			submitted, err := bc.Submit(ctx, bid)
			if err != nil {
				return err
			}
			if submitted {
				status = "pending_approval"
			}
		}
		if status == "pending_approval" {
			if err := bc.Approve(ctx, c.Token.Token, bid); err != nil {
				pending("broadcast_approval")
				return nil
			}
			status = "approved"
		}
		if status == "sent" || status == "sending" {
			_ = bc.Retry(ctx, bid)
		} else if err := bc.Send(ctx, bid); errors.Is(err, ErrApprovalNeeded) {
			pending("broadcast_approval")
			return nil
		} else if err != nil {
			return err
		}
		for _, d := range reachable {
			d.BroadcastID = &bid
			d.set("queued", "", false, c.Now)
		}
		return nil
	}()
	if err != nil {
		for _, d := range reachable {
			if bid != "" {
				d.BroadcastID = &bid
			}
			d.set("failed", "broadcast_refused: "+err.Error(), true, c.Now)
		}
	}
}

// syncEmail folds Broadcast's recipient states into the email deliveries; false when nothing changed or Broadcast
// cannot answer, in which case the last known states stand.
func (s *Service) syncEmail(ctx context.Context, rows []*Delivery) bool {
	if s.Broadcast == nil {
		return false
	}
	byBroadcast := map[string][]*Delivery{}
	for _, d := range rows {
		if d.Channel == "email" && d.BroadcastID != nil && d.ContactID != nil {
			byBroadcast[*d.BroadcastID] = append(byBroadcast[*d.BroadcastID], d)
		}
	}
	changed := false
	for bid, ds := range byBroadcast {
		rs, ex, err := s.Broadcast.Recipients(ctx, bid)
		if err != nil {
			continue
		}
		for _, d := range ds {
			for _, r := range rs {
				if r.ContactID == *d.ContactID && r.Channel == "email" && (r.Status != d.Status || len(r.Events) != len(d.Events)) {
					d.Status, d.Reason, d.Retryable, d.UpdatedAt = r.Status, r.Reason, r.Retryable, r.UpdatedAt
					if r.Events != nil {
						d.Events = r.Events
					}
					changed = true
				}
			}
			for _, x := range ex {
				if x.ContactID == *d.ContactID && x.Channel == "email" && d.Status != "excluded" {
					d.Status, d.Reason, d.Retryable = "excluded", x.Reason, false
					changed = true
				}
			}
		}
	}
	return changed
}
