package recordings

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// StationStatus is the part of a device service status row this package reads.
type StationStatus struct {
	StationID    string                `json:"station_id"`
	Status       string                `json:"status"`
	LastSeen     time.Time             `json:"last_seen"`
	Recordings   []wire.RecordingIndex `json:"recordings"`
	Clips        []wire.ClipStatus     `json:"clips"`
	DesiredClips []wire.ClipRequest    `json:"desired_clips"`
}

type Device interface {
	Stations(ctx context.Context) ([]StationStatus, error)
	SetClips(ctx context.Context, station string, clips []wire.ClipRequest) error
}

// Caller calls another platform service as this one, with a token read from a file on every call so it can rotate.
type Caller struct {
	URL       string
	TokenFile string
	HTTP      *http.Client
}

func (c *Caller) do(ctx context.Context, method, path string, body any, out any) error {
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.URL, "/")+path, rdr)
	if err != nil {
		return err
	}
	tok, err := os.ReadFile(c.TokenFile)
	if err != nil {
		return fmt.Errorf("recordings: service token: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(tok)))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("%s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(data)))
	}
	if out != nil {
		return json.Unmarshal(data, out)
	}
	return nil
}

type DeviceClient struct{ Caller }

func (d *DeviceClient) Stations(ctx context.Context) ([]StationStatus, error) {
	var out struct {
		Stations []StationStatus `json:"stations"`
	}
	err := d.do(ctx, http.MethodGet, "/v1/stations/status", nil, &out)
	return out.Stations, err
}

func (d *DeviceClient) SetClips(ctx context.Context, station string, clips []wire.ClipRequest) error {
	if clips == nil {
		clips = []wire.ClipRequest{}
	}
	return d.do(ctx, http.MethodPut, "/v1/stations/"+url.PathEscape(station)+"/desired-state/clips", clips, nil)
}

// Happening is something a trigger rule may request clips for: a catalogue event or an alarm.
type Happening struct {
	Ref      string
	Title    string
	At       time.Time
	Duration time.Duration
	Volcano  string
	Type     string   // event type
	Mag      *float64 // event magnitude
	Source   string   // alarm source
	Severity string   // alarm severity
}

type Sources interface {
	Events(ctx context.Context, volcano string, from, to time.Time) ([]Happening, error)
	Alarms(ctx context.Context, from, to time.Time) ([]Happening, error)
}

// SourceClients reads the events service's catalogue and the alarms service's board. Either URL may be empty.
type SourceClients struct {
	EventsAPI, AlarmsAPI *Caller
}

func (s SourceClients) Events(ctx context.Context, volcano string, from, to time.Time) ([]Happening, error) {
	if s.EventsAPI == nil || s.EventsAPI.URL == "" {
		return nil, nil
	}
	q := url.Values{"volcano": {volcano}, "start": {from.Format(time.RFC3339)}, "end": {to.Format(time.RFC3339)}, "limit": {"1000"}}
	var out struct {
		Events []struct {
			ID        string     `json:"id"`
			Volcano   string     `json:"volcano"`
			Time      time.Time  `json:"time"`
			DurationS float64    `json:"duration_s"`
			Type      string     `json:"type"`
			Magnitude *float64   `json:"magnitude"`
			DeletedAt *time.Time `json:"deleted_at"`
		} `json:"events"`
	}
	if err := s.EventsAPI.do(ctx, http.MethodGet, "/v1/events?"+q.Encode(), nil, &out); err != nil {
		return nil, err
	}
	var hs []Happening
	for _, e := range out.Events {
		if e.DeletedAt != nil {
			continue
		}
		title := e.Type
		if e.Magnitude != nil {
			title = fmt.Sprintf("%s M%.1f", e.Type, *e.Magnitude)
		}
		hs = append(hs, Happening{Ref: e.ID, Title: title, At: e.Time, Duration: time.Duration(e.DurationS * float64(time.Second)),
			Volcano: e.Volcano, Type: e.Type, Mag: e.Magnitude})
	}
	return hs, nil
}

func (s SourceClients) Alarms(ctx context.Context, from, to time.Time) ([]Happening, error) {
	if s.AlarmsAPI == nil || s.AlarmsAPI.URL == "" {
		return nil, nil
	}
	var out struct {
		Alarms []struct {
			ID       string    `json:"id"`
			Source   string    `json:"source"`
			Severity string    `json:"severity"`
			Title    string    `json:"title"`
			RaisedAt time.Time `json:"raised_at"`
			Subject  struct {
				Kind string `json:"kind"`
				ID   string `json:"id"`
			} `json:"subject"`
		} `json:"alarms"`
	}
	if err := s.AlarmsAPI.do(ctx, http.MethodGet, "/v1/alarms?state=all&limit=1000", nil, &out); err != nil {
		return nil, err
	}
	var hs []Happening
	for _, a := range out.Alarms {
		if a.RaisedAt.Before(from) || a.RaisedAt.After(to) {
			continue
		}
		h := Happening{Ref: a.ID, Title: a.Title, At: a.RaisedAt, Source: a.Source, Severity: a.Severity}
		if a.Subject.Kind == "volcano" {
			h.Volcano = a.Subject.ID
		}
		hs = append(hs, h)
	}
	return hs, nil
}
