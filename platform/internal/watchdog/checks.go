package watchdog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

type status int

const (
	// unknown: something underneath failed, so this cannot be judged. It changes nothing.
	unknown status = iota
	ok
	failed
)

// finding is what one round says about one condition. A check can have several.
type finding struct {
	Key    string
	Status status
	Text   string
}

const maxBody = 32 << 20

func (c *Config) get(ctx context.Context, client *http.Client, address, token string) (code int, date time.Time, body []byte, err error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return 0, date, nil, bare(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := client.Do(req)
	if err != nil {
		return 0, date, nil, bare(err)
	}
	defer res.Body.Close()
	body, err = io.ReadAll(io.LimitReader(res.Body, maxBody))
	date, _ = http.ParseTime(res.Header.Get("Date"))
	return res.StatusCode, date, body, bare(err)
}

// bare drops the address from an HTTP error: it can hold a secret, and these texts are sent to people.
func bare(err error) error {
	var u *url.Error
	if errors.As(err, &u) {
		if u.Timeout() {
			return errors.New("no answer in time")
		}
		return u.Err
	}
	return err
}

func (c *Config) checkHTTP(ctx context.Context, k CheckConfig) []finding {
	f := finding{Key: k.ID, Status: failed}
	code, _, body, err := c.get(ctx, c.client, k.URL, k.Token)
	switch {
	case err != nil:
		f.Text = k.ID + " cannot be reached: " + err.Error()
	case code >= 400:
		f.Text = fmt.Sprintf("%s answers with an error (HTTP %d)", k.ID, code)
	case k.Contains != "" && !strings.Contains(string(body), k.Contains):
		f.Text = k.ID + " answers, but not with the expected text"
	default:
		f.Status, f.Text = ok, k.ID+" answers"
	}
	return []finding{f}
}

// checkKaldera asks through the console's address what only a working platform can answer. Everything after the first
// step is unknown while the console cannot be reached: one outage is one message.
func (c *Config) checkKaldera(ctx context.Context, k CheckConfig) []finding {
	client := *c.client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	reach := finding{Key: k.ID + "/reach", Status: ok, Text: "Kaldera can be reached"}
	code, _, _, err := c.get(ctx, &client, k.URL+"/healthz", "")
	if err != nil {
		reach.Status, reach.Text = failed, "Kaldera cannot be reached: "+err.Error()
	} else if code != http.StatusOK {
		reach.Status, reach.Text = failed, fmt.Sprintf("Kaldera's console answers with an error (HTTP %d)", code)
	}
	if reach.Status != ok {
		return []finding{reach}
	}
	out := []finding{reach}
	out = append(out, c.kalderaHealth(ctx, &client, k)...)
	return append(out, c.kalderaAlarms(ctx, &client, k)...)
}

// ask returns the server's own time with the answer, so ages do not depend on this machine's clock.
func (c *Config) ask(ctx context.Context, client *http.Client, k CheckConfig, path string, into any) (time.Time, error) {
	code, date, body, err := c.get(ctx, client, k.URL+path, k.Token)
	switch {
	case err != nil:
		return date, err
	case code == http.StatusUnauthorized || code == http.StatusForbidden:
		return date, fmt.Errorf("it refuses the watchdog's token (HTTP %d): expired, revoked or without the viewer role", code)
	case code != http.StatusOK:
		return date, fmt.Errorf("HTTP %d", code)
	}
	if err := json.Unmarshal(body, into); err != nil {
		return date, errors.New("the answer is not what Kaldera sends")
	}
	if date.IsZero() {
		date = time.Now()
	}
	return date, nil
}

func (c *Config) kalderaHealth(ctx context.Context, client *http.Client, k CheckConfig) []finding {
	h := finding{Key: k.ID + "/health", Status: ok, Text: "Kaldera checks its own health"}
	d := finding{Key: k.ID + "/data"}
	var r struct {
		At      time.Time `json:"at"`
		Streams []struct {
			Gateway *time.Time `json:"gateway_last_end"`
			Ingest  *time.Time `json:"ingest_last_end"`
			Archive *time.Time `json:"archive_last_end"`
		} `json:"streams"`
	}
	now, err := c.ask(ctx, client, k, "/api/health/v1/health", &r)
	healthWithin, dataWithin := time.Duration(*k.HealthWithin), time.Duration(*k.DataWithin)
	switch {
	case err != nil:
		h.Status, h.Text = failed, "Kaldera's health service does not answer properly: "+err.Error()
	case healthWithin > 0 && now.Sub(r.At) > healthWithin:
		h.Status, h.Text = failed, "Kaldera stopped checking its own health "+age(now.Sub(r.At))+" ago"
	}
	if h.Status != ok || dataWithin == 0 {
		return []finding{h, d}
	}

	var newest, atGateway time.Time
	take := func(into *time.Time, t *time.Time) {
		// A station whose clock runs ahead must not hide that every other one is silent.
		if t != nil && t.After(*into) && t.Before(now.Add(time.Minute)) {
			*into = *t
		}
	}
	for _, s := range r.Streams {
		take(&newest, s.Ingest)
		take(&newest, s.Archive)
		take(&atGateway, s.Gateway)
	}
	switch {
	case len(r.Streams) == 0:
		d.Status, d.Text = failed, "Kaldera lists no station data at all"
	case newest.IsZero():
		d.Status, d.Text = failed, "Kaldera has no data from any station"
	case now.Sub(newest) > dataWithin:
		d.Status, d.Text = failed, "No new data from any station for "+age(now.Sub(newest))
	default:
		d.Status, d.Text = ok, "Station data is arriving"
	}
	if d.Status == failed && !atGateway.IsZero() && now.Sub(atGateway) <= dataWithin {
		d.Text += "; it still arrives at a gateway, so the fault is between the gateway and Kaldera"
	}
	return []finding{h, d}
}

func (c *Config) kalderaAlarms(ctx context.Context, client *http.Client, k CheckConfig) []finding {
	a := finding{Key: k.ID + "/alarms", Status: ok, Text: "Alarms are being evaluated"}
	p := finding{Key: k.ID + "/pages"}
	within := time.Duration(*k.AlarmsWithin)
	if within == 0 {
		return []finding{a, p}
	}
	var r struct {
		Sources []struct {
			Source string     `json:"source"`
			LastOK *time.Time `json:"last_ok"`
			Error  string     `json:"last_error"`
		} `json:"sources"`
	}
	now, err := c.ask(ctx, client, k, "/api/alarms/v1/sources", &r)
	if err != nil {
		a.Status, a.Text = failed, "Kaldera's alarm service does not answer properly: "+err.Error()
		return []finding{a, p}
	}
	// The alarm service reads the health service every 30 s, whatever happens at the volcano.
	var last *time.Time
	for _, s := range r.Sources {
		if s.Source == "health" {
			last = s.LastOK
		}
	}
	if last == nil {
		a.Status, a.Text = failed, "Kaldera's alarm service has never read the platform's health"
	} else if now.Sub(*last) > within {
		a.Status, a.Text = failed, "Kaldera stopped evaluating alarms "+age(now.Sub(*last))+" ago"
	}

	var open struct {
		Alarms []struct {
			Title string `json:"title"`
			State string `json:"state"`
			Steps []struct {
				Status string `json:"status"`
			} `json:"steps"`
		} `json:"alarms"`
	}
	if _, err := c.ask(ctx, client, k, "/api/alarms/v1/alarms?state=active&limit=1000", &open); err != nil {
		if a.Status == ok {
			a.Status, a.Text = failed, "Kaldera's alarm list cannot be read: "+err.Error()
		}
		return []finding{a, p}
	}
	var unheard []string
	for _, x := range open.Alarms {
		reached := len(x.Steps) == 0 || x.State != "raised"
		for _, s := range x.Steps {
			reached = reached || s.Status == "sent" || s.Status == "sending"
		}
		if !reached {
			unheard = append(unheard, x.Title)
		}
	}
	p.Status, p.Text = ok, "Every alarm that pages reached someone"
	if n := len(unheard); n == 1 {
		p.Status, p.Text = failed, "Kaldera could not tell anyone about an alarm: "+unheard[0]
	} else if n > 1 {
		p.Status, p.Text = failed, fmt.Sprintf("Kaldera could not tell anyone about %d alarms, the first: %s", n, unheard[0])
	}
	return []finding{a, p}
}

func age(d time.Duration) string {
	switch {
	case d < 2*time.Minute:
		return fmt.Sprintf("%d seconds", int(d.Seconds()))
	case d < 2*time.Hour:
		return fmt.Sprintf("%d minutes", int(d.Minutes()))
	case d < 48*time.Hour:
		return fmt.Sprintf("%d hours", int(d.Hours()))
	}
	return fmt.Sprintf("%d days", int(d.Hours()/24))
}
