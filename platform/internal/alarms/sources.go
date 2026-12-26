package alarms

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

// Collector polls one owning service for the conditions it reports now. The service keeps its own thresholds and
// rules; the collector only turns its answer into signals.
type Collector struct {
	Source string
	Fetch  func(ctx context.Context) ([]Signal, error)
}

// Client reads the owning services as the service's own principal.
type Client struct {
	TokenFile string
	Token     string
	HTTP      *http.Client
}

func (c *Client) get(ctx context.Context, url string, out any) error {
	tok, err := readToken(c.TokenFile, c.Token)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 15 * time.Second}
	}
	res, err := hc.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if res.StatusCode != 200 {
		return fmt.Errorf("GET %s: %d %s", url, res.StatusCode, strings.TrimSpace(string(body[:min(len(body), 200)])))
	}
	return json.Unmarshal(body, out)
}

func trimURL(u string) string { return strings.TrimRight(u, "/") }

// Health incidents, consumer-group lag among them: one alarm per open incident, keyed by the incident's key.
func HealthCollector(c *Client, url string) Collector {
	return Collector{Source: "health", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Open []struct {
				Key  string `json:"key"`
				Root struct {
					ID, Kind, Layer string
				} `json:"root"`
				Reason     string     `json:"reason"`
				Evidence   []string   `json:"evidence"`
				Impacted   []any      `json:"impacted"`
				ResolvedAt *time.Time `json:"resolved_at"`
			} `json:"open"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/health", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, i := range r.Open {
			if i.ResolvedAt != nil {
				continue
			}
			detail := i.Reason
			if len(i.Evidence) > 0 {
				detail += ": " + strings.Join(i.Evidence, "; ")
			}
			if len(i.Impacted) > 0 {
				detail += fmt.Sprintf(" (%d impacted)", len(i.Impacted))
			}
			out = append(out, Signal{Source: "health", Key: "health:" + i.Key, Severity: healthSeverity(i.Root.Kind, i.Root.Layer),
				Title: i.Root.Kind + " " + i.Root.ID + ": " + i.Reason, Detail: detail, SourceRef: i.Key,
				Subject: Subject{Kind: subjectKind(i.Root.Kind), ID: i.Root.ID, Label: i.Root.ID}})
		}
		return out, nil
	}}
}

func healthSeverity(kind, layer string) string {
	switch {
	case kind == "backup":
		return "medium"
	case kind == "service" || layer == "data-services" || kind == "gateway" || kind == "acquisition-server":
		return "high"
	case kind == "stream":
		return "low"
	default:
		return "medium"
	}
}

func subjectKind(k string) string {
	for _, x := range subjectKinds {
		if x == k {
			return k
		}
	}
	return "other"
}

var laharSeverity = map[string]string{"watch": "medium", "warning": "high", "flow": "critical"}

// Lahar: one alarm per river whose state is above normal; the lahar service computes the state from its thresholds.
func LaharCollector(c *Client, url string) Collector {
	return Collector{Source: "lahar", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alarms []struct {
				Name    string `json:"name"`
				RiverID string `json:"river_id"`
				State   string `json:"state"`
				Reasons []struct {
					Kind      string  `json:"kind"`
					Value     float64 `json:"value"`
					Threshold float64 `json:"threshold"`
				} `json:"reasons"`
			} `json:"alarms"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alarms", &r); err != nil {
			return nil, err
		}
		names := map[string]string{}
		var rivers struct {
			Rivers []struct {
				ID          string `json:"id"`
				DisplayName string `json:"display_name"`
			} `json:"rivers"`
		}
		if c.get(ctx, trimURL(url)+"/v1/rivers", &rivers) == nil {
			for _, x := range rivers.Rivers {
				names[x.ID] = x.DisplayName
			}
		}
		var out []Signal
		for _, a := range r.Alarms {
			sev, ok := laharSeverity[a.State]
			if !ok {
				continue
			}
			var reasons []string
			for _, x := range a.Reasons {
				text := x.Kind
				if x.Threshold > 0 {
					text += fmt.Sprintf(" %g ≥ %g", x.Value, x.Threshold)
				}
				if !slices.Contains(reasons, text) {
					reasons = append(reasons, text)
				}
			}
			label := names[a.RiverID]
			if label == "" {
				label = a.RiverID
			}
			out = append(out, Signal{Source: "lahar", Key: "lahar:" + a.RiverID, Severity: sev, Title: "Lahar " + a.State + ": " + label,
				Detail: strings.Join(reasons, ", "), SourceRef: a.Name, Subject: Subject{Kind: "river", ID: a.RiverID, Label: label}})
		}
		return out, nil
	}}
}

var gasSeverity = map[string]string{"watch": "medium", "warning": "high"}

// Gas: one alarm per volcano and gas condition above the thresholds the gas service keeps.
func GasCollector(c *Client, url string) Collector {
	return Collector{Source: "gas", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alarms []struct {
				Name      string `json:"name"`
				ID        string `json:"id"`
				VolcanoID string `json:"volcano_id"`
				Kind      string `json:"kind"`
				Level     string `json:"level"`
				Detail    string `json:"detail"`
			} `json:"alarms"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alarms", &r); err != nil {
			return nil, err
		}
		titles := map[string]string{"so2_flux": "SO2 flux", "co2_so2": "CO2/SO2", "h2s_so2": "H2S/SO2"}
		var out []Signal
		for _, a := range r.Alarms {
			sev, ok := gasSeverity[a.Level]
			if !ok {
				continue
			}
			what := titles[a.Kind]
			if what == "" {
				what = a.Kind
			}
			out = append(out, Signal{Source: "gas", Key: "gas:" + a.ID, Severity: sev, Title: "Gas " + a.Level + ": " + what + " at " + a.VolcanoID,
				Detail: a.Detail, SourceRef: a.Name, Subject: Subject{Kind: "volcano", ID: a.VolcanoID, Label: a.VolcanoID}})
		}
		return out, nil
	}}
}

// Similarity: one alarm per repeating-event family whose rate jumped, by the thresholds in the volcano's settings.
func SimilarityCollector(c *Client, url string) Collector {
	return Collector{Source: "similarity", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alarms []struct {
				Name      string `json:"name"`
				ID        string `json:"id"`
				VolcanoID string `json:"volcano_id"`
				FamilyID  string `json:"family_id"`
				Detail    string `json:"detail"`
			} `json:"alarms"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alarms", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, a := range r.Alarms {
			out = append(out, Signal{Source: "similarity", Key: "similarity:" + a.ID, Severity: "medium",
				Title: "Repeating events: family " + a.FamilyID + " at " + a.VolcanoID, Detail: a.Detail, SourceRef: a.Name,
				Subject: Subject{Kind: "volcano", ID: a.VolcanoID, Label: a.VolcanoID}})
		}
		return out, nil
	}}
}

// ASL: a volcano whose network reduced displacement stayed above its threshold.
func ASLCollector(c *Client, url string) Collector {
	return Collector{Source: "asl", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alarms []struct {
				Name      string `json:"name"`
				ID        string `json:"id"`
				VolcanoID string `json:"volcano_id"`
				Detail    string `json:"detail"`
			} `json:"alarms"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alarms", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, a := range r.Alarms {
			out = append(out, Signal{Source: "asl", Key: "asl:" + a.ID, Severity: "high", Title: "High reduced displacement at " + a.VolcanoID,
				Detail: a.Detail, SourceRef: a.Name, Subject: Subject{Kind: "volcano", ID: a.VolcanoID, Label: a.VolcanoID}})
		}
		return out, nil
	}}
}

var infrasoundSeverity = map[string]string{"watch": "medium", "warning": "high"}

// Infrasound: explosions from the vent above the reduced pressure levels in the volcano's array settings.
func InfrasoundCollector(c *Client, url string) Collector {
	return Collector{Source: "infrasound", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alarms []struct {
				Name      string `json:"name"`
				ID        string `json:"id"`
				VolcanoID string `json:"volcano_id"`
				Level     string `json:"level"`
				Detail    string `json:"detail"`
			} `json:"alarms"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alarms", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, a := range r.Alarms {
			sev, ok := infrasoundSeverity[a.Level]
			if !ok {
				continue
			}
			out = append(out, Signal{Source: "infrasound", Key: "infrasound:" + a.ID, Severity: sev, Title: "Explosion " + a.Level + " at " + a.VolcanoID,
				Detail: a.Detail, SourceRef: a.Name, Subject: Subject{Kind: "volcano", ID: a.VolcanoID, Label: a.VolcanoID}})
		}
		return out, nil
	}}
}

var thermalSeverity = map[string]string{"watch": "medium", "warning": "high"}

// Thermal: ROIs over their threshold or anomalous against their baseline, and new satellite hotspots near a volcano.
func ThermalCollector(c *Client, url string) Collector {
	return Collector{Source: "thermal", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alarms []struct {
				Name      string `json:"name"`
				ID        string `json:"id"`
				VolcanoID string `json:"volcano_id"`
				Kind      string `json:"kind"`
				Level     string `json:"level"`
				Camera    string `json:"camera"`
				Detail    string `json:"detail"`
			} `json:"alarms"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alarms", &r); err != nil {
			return nil, err
		}
		titles := map[string]string{"roi_threshold": "Thermal ROI over threshold", "roi_anomaly": "Thermal anomaly", "hotspot": "Satellite hotspot"}
		var out []Signal
		for _, a := range r.Alarms {
			sev, ok := thermalSeverity[a.Level]
			if !ok {
				continue
			}
			what := titles[a.Kind]
			if what == "" {
				what = a.Kind
			}
			subject := Subject{Kind: "volcano", ID: a.VolcanoID, Label: a.VolcanoID}
			if a.Camera != "" {
				subject = Subject{Kind: "stream", ID: a.Camera, Label: a.Camera}
			}
			out = append(out, Signal{Source: "thermal", Key: "thermal:" + a.ID, Severity: sev, Title: what + " at " + a.VolcanoID,
				Detail: a.Detail, SourceRef: a.Name, Subject: subject})
		}
		return out, nil
	}}
}

// Aviation: a volcano whose VONA is overdue for re-issue.
func AviationCollector(c *Client, url string) Collector {
	return Collector{Source: "aviation", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Volcanoes []struct {
				Volcano    string `json:"volcano"`
				ColourCode string `json:"colour_code"`
				Due        struct {
					State  string     `json:"state"`
					DueAt  *time.Time `json:"due_at"`
					Reason *string    `json:"reason"`
				} `json:"due"`
			} `json:"volcanoes"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/volcanoes", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, v := range r.Volcanoes {
			if v.Due.State != "overdue" {
				continue
			}
			detail := "the aviation colour code is " + v.ColourCode
			if v.Due.DueAt != nil {
				detail += "; the next VONA was due " + v.Due.DueAt.UTC().Format("2006-01-02 15:04Z")
			}
			if v.Due.Reason != nil {
				detail += " (" + *v.Due.Reason + ")"
			}
			out = append(out, Signal{Source: "aviation", Key: "aviation:overdue:" + v.Volcano, Severity: "high", Title: "VONA re-issue overdue: " + v.Volcano,
				Detail: detail, Subject: Subject{Kind: "volcano", ID: v.Volcano, Label: v.Volcano}})
		}
		return out, nil
	}}
}

// Twin: open predictions that a station will cross a limit (battery, storage and the like).
func TwinCollector(c *Client, url string) Collector {
	return Collector{Source: "twin", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Predictions []struct {
				ID, Name, Station, Kind, Severity, State string
				CrossesAt                                string  `json:"crosses_at"`
				Confidence                               float64 `json:"confidence"`
			} `json:"predictions"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/predictions", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, p := range r.Predictions {
			if p.State != "open" {
				continue
			}
			sev := "low"
			if p.Severity == "critical" {
				sev = "medium"
			}
			out = append(out, Signal{Source: "twin", Key: "twin:" + p.ID, Severity: sev, Title: "Forecast " + p.Kind + ": " + p.Station,
				Detail:    fmt.Sprintf("%s is expected to cross its limit at %s (confidence %.0f%%)", p.Kind, p.CrossesAt, p.Confidence*100),
				SourceRef: p.Name, Subject: Subject{Kind: "station", ID: p.Station, Label: p.Station}})
		}
		return out, nil
	}}
}

// EventAlert is an activity alert of the events service, as its API and its Kafka transitions carry it.
type EventAlert struct {
	Name        string  `json:"name"`
	ID          string  `json:"id"`
	Volcano     string  `json:"volcano"`
	DisplayName string  `json:"display_name"`
	Severity    string  `json:"severity"`
	Measure     string  `json:"measure"`
	WindowS     int     `json:"window_s"`
	Threshold   float64 `json:"threshold"`
	State       string  `json:"state"`
	Value       float64 `json:"value"`
}

var eventSeverity = map[string]string{"critical": "critical", "warning": "high", "info": "low"}

func (e EventAlert) signal() Signal {
	sev := eventSeverity[e.Severity]
	if sev == "" {
		sev = "medium"
	}
	return Signal{Source: "events", Key: "events:" + e.ID, Severity: sev, Title: e.DisplayName + ": " + e.Volcano,
		Detail:    fmt.Sprintf("%s is %g against a threshold of %g over %d min", e.Measure, e.Value, e.Threshold, e.WindowS/60),
		SourceRef: e.Name, Subject: Subject{Kind: "volcano", ID: e.Volcano, Label: e.Volcano}}
}

// EventsCollector polls the firing activity alerts, for when there is no Kafka to follow their transitions.
func EventsCollector(c *Client, url string) Collector {
	return Collector{Source: "events", Fetch: func(ctx context.Context) ([]Signal, error) {
		var r struct {
			Alerts []EventAlert `json:"alerts"`
		}
		if err := c.get(ctx, trimURL(url)+"/v1/alerts?state=firing", &r); err != nil {
			return nil, err
		}
		var out []Signal
		for _, a := range r.Alerts {
			out = append(out, a.signal())
		}
		return out, nil
	}}
}

// Collect polls a source once: its conditions are raised, and the open alarms of the source it no longer reports are
// cleared. A failed poll changes no alarm.
func (s *Service) Collect(ctx context.Context, col Collector) error {
	sigs, err := col.Fetch(ctx)
	now := s.now()
	if err != nil {
		s.recordSource(ctx, col.Source, "poll", now, err)
		return err
	}
	seen := map[string]bool{}
	err = s.Store.Write(ctx, func(t tx) error {
		for _, sig := range sigs {
			seen[sig.Key] = true
			s.raise(t, sig, now, "source:"+col.Source)
		}
		for _, a := range allAlarms(t) {
			if a.Source == col.Source && a.Active && !seen[a.Key] {
				s.clear(t, a.Key, now, "source:"+col.Source)
			}
		}
		return nil
	})
	s.recordSource(ctx, col.Source, "poll", now, err)
	return err
}

func (s *Service) recordSource(ctx context.Context, source, mode string, now time.Time, failure error) {
	err := s.Store.Write(ctx, func(t tx) error {
		var st SourceStatus
		t.Get(kState, "source."+source, &st)
		st.Source, st.Mode = source, mode
		if failure == nil {
			st.LastOK, st.LastErr, st.ErrAt = &now, "", nil
		} else {
			st.LastErr, st.ErrAt = failure.Error(), &now
		}
		t.Put(kState, "source."+source, &st)
		return nil
	})
	if err != nil && ctx.Err() == nil {
		slog.Error("alarms: recording a source", "source", source, "err", err)
	}
}

// RunCollectors polls every collector each interval until ctx ends.
func (s *Service) RunCollectors(ctx context.Context, every time.Duration, cols []Collector) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		for _, col := range cols {
			if err := s.Collect(ctx, col); err != nil && ctx.Err() == nil {
				slog.Warn("alarms: source poll failed", "source", col.Source, "err", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// EventTransition applies one activity-alert transition from the events service's Kafka topic.
func (s *Service) EventTransition(ctx context.Context, what string, a EventAlert) error {
	now := s.now()
	err := s.Store.Write(ctx, func(t tx) error {
		switch what {
		case "firing", "updated":
			s.raise(t, a.signal(), now, "source:events")
		case "resolved":
			s.clear(t, "events:"+a.ID, now, "source:events")
		case "acknowledged":
			var list []Alarm
			t.List(kAlarms, docstore.Query{Where: map[string]string{"dedup_key": "events:" + a.ID}}, &list)
			if len(list) > 0 && list[0].Open() {
				x := list[0]
				x.log(Entry{At: now, Kind: "note", By: "source:events", Note: "acknowledged in the events service"})
				t.Put(kAlarms, x.ID, &x)
			}
		}
		return nil
	})
	s.recordSource(ctx, "events", "kafka", now, err)
	return err
}
