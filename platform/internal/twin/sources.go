package twin

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// ErrNoSource is what a source answers when it is not configured.
var ErrNoSource = errors.New("twin: source not configured")

// Sources is what the twin reads from the owning services, as its own service principal.
type Sources interface {
	Network(ctx context.Context) (*wire.NetworkDocument, error)
	RegistryChanges(ctx context.Context, since time.Time) ([]wire.ObjectEvent, error)
	Gateways(ctx context.Context) ([]Gateway, error)
	Stations(ctx context.Context) ([]StationStatus, error)
	QC(ctx context.Context) (*QCReport, error)
	SOH(ctx context.Context, station string, from, to time.Time) ([]SOHReading, error)
	Incidents(ctx context.Context) ([]Incident, error)
	Maintenance(ctx context.Context) ([]Schedule, error)
	Tasks(ctx context.Context) ([]Task, error)
	Events(ctx context.Context, catalogue, volcano string, from, to time.Time) ([]CatalogueEvent, error)
}

type GatewayLink struct {
	LinkID string   `json:"link_id"`
	Up     bool     `json:"up"`
	RTTMs  *float64 `json:"rtt_ms"`
	Loss   *float64 `json:"loss"`
}

type Gateway struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
	Status struct {
		Streams []struct {
			SID string `json:"sid"`
		} `json:"streams"`
		Links []GatewayLink `json:"links"`
	} `json:"status"`
}

type StationStatus struct {
	Name             string `json:"name"`
	StationID        string `json:"station_id"`
	Status           string `json:"status"`
	AgentVersion     string `json:"agent_version"`
	DesiredVersion   int    `json:"desired_version"`
	SampleIntervalMs int    `json:"sample_interval_ms"`
	Channels         []struct {
		ID string `json:"id"`
	} `json:"channels"`
	Agent *struct {
		Version string `json:"version"`
	} `json:"agent"`
	Components []struct {
		Name   string `json:"name"`
		OK     bool   `json:"ok"`
		Detail string `json:"detail"`
	} `json:"components"`
}

type Flag struct {
	Kind     string `json:"kind"`
	Severity string `json:"severity"`
}

type QCReport struct {
	Streams []struct {
		SID        string   `json:"sid"`
		LatencyP95 *float64 `json:"latency_p95"`
		Flags      []Flag   `json:"flags"`
		Noise      *struct {
			NLNMDistanceDB *float64 `json:"nlnm_distance_db"`
		} `json:"noise"`
	} `json:"streams"`
	GPS []struct {
		Station string `json:"station"`
		Locked  bool   `json:"locked"`
	} `json:"gps"`
	SOH []struct {
		Station      string             `json:"station"`
		BatteryV     *float64           `json:"battery_v"`
		TemperatureC *float64           `json:"temperature_c"`
		MassPct      map[string]float64 `json:"mass_position_pct"`
		Flags        []Flag             `json:"flags"`
	} `json:"soh"`
	Limits struct {
		BatteryFaultV   float64 `json:"battery_fault_v"`
		BatteryWarningV float64 `json:"battery_warning_v"`
		MassWarningPct  float64 `json:"mass_position_warning_pct"`
	} `json:"limits"`
}

type SOHReading struct {
	At       time.Time          `json:"at"`
	BatteryV *float64           `json:"battery_v"`
	MassPos  map[string]float64 `json:"mass_pos"`
}

type Incident struct {
	Key      string    `json:"key"`
	OpenedAt time.Time `json:"opened_at"`
	Resolved *string   `json:"resolved_at"`
	Reason   string    `json:"reason"`
	Owner    string    `json:"owner"`
	Root     struct {
		Kind  string `json:"kind"`
		ID    string `json:"id"`
		Layer string `json:"layer"`
	} `json:"root"`
}

type Schedule struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Station string `json:"station"`
	SiteID  string `json:"site_id"`
	AssetID string `json:"asset_id"`
	Title   string `json:"title"`
	Log     []struct {
		ID    string     `json:"id"`
		Day   string     `json:"day"`
		At    *time.Time `json:"at"`
		By    string     `json:"by"`
		Notes string     `json:"notes"`
	} `json:"log"`
}

type Task struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Title    string   `json:"title"`
	Status   string   `json:"status"`
	Stations []string `json:"stations"`
	Sites    []string `json:"sites"`
	Assets   []string `json:"assets"`
	Activity []struct {
		ID   string    `json:"id"`
		At   time.Time `json:"at"`
		By   string    `json:"by"`
		Kind string    `json:"kind"`
		From string    `json:"from"`
		To   string    `json:"to"`
	} `json:"activity"`
}

type CatalogueEvent struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Time      time.Time `json:"time"`
	Magnitude *float64  `json:"magnitude"`
	Picks     []struct {
		SID   string `json:"sid"`
		Phase string `json:"phase"`
	} `json:"picks"`
	Origin *struct {
		Latitude  float64 `json:"latitude"`
		Longitude float64 `json:"longitude"`
	} `json:"origin"`
}

// HTTPSources reads each service's API with the twin's own token. A service without a URL is not read.
type HTTPSources struct {
	Registry, Device, QCURL, Health, Planner, EventsURL string
	Deformation, FDSNWS, Thermal                        string
	// TokenFile holds the twin's service token; it is read on every request, so it may be rotated. Token is used
	// when TokenFile is empty.
	TokenFile string
	Token     string
	HTTP      *http.Client
}

func (h *HTTPSources) token() (string, error) {
	if h.TokenFile == "" {
		return h.Token, nil
	}
	b, err := os.ReadFile(h.TokenFile)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

func (h *HTTPSources) get(ctx context.Context, base, path string, q url.Values) (*http.Response, error) {
	return h.getAllowing(ctx, base, path, q)
}

// getAllowing is get that answers nil, nil for the given statuses (no content, say).
func (h *HTTPSources) getAllowing(ctx context.Context, base, path string, q url.Values, allow ...int) (*http.Response, error) {
	if base == "" {
		return nil, ErrNoSource
	}
	tok, err := h.token()
	if err != nil {
		return nil, fmt.Errorf("twin: service token: %w", err)
	}
	u := strings.TrimRight(base, "/") + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	if tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	c := h.HTTP
	if c == nil {
		c = &http.Client{Timeout: 10 * time.Second}
	}
	res, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	if slices.Contains(allow, res.StatusCode) {
		res.Body.Close()
		return nil, nil
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, fmt.Errorf("twin: GET %s: %s", path, res.Status)
	}
	return res, nil
}

func (h *HTTPSources) getJSON(ctx context.Context, base, path string, q url.Values, out any) error {
	res, err := h.get(ctx, base, path, q)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	return json.NewDecoder(res.Body).Decode(out)
}

func (h *HTTPSources) Network(ctx context.Context) (*wire.NetworkDocument, error) {
	var d wire.NetworkDocument
	if err := h.getJSON(ctx, h.Registry, "/v1/network", nil, &d); err != nil {
		return nil, err
	}
	return &d, nil
}

func (h *HTTPSources) RegistryChanges(ctx context.Context, since time.Time) ([]wire.ObjectEvent, error) {
	var out []wire.ObjectEvent
	for offset := 0; offset < 10000; offset += 500 {
		var page struct {
			Events []wire.ObjectEvent `json:"events"`
		}
		q := url.Values{"since": {since.UTC().Format(time.RFC3339Nano)}, "limit": {"500"}, "offset": {fmt.Sprint(offset)}}
		if err := h.getJSON(ctx, h.Registry, "/v1/changes", q, &page); err != nil {
			return nil, err
		}
		out = append(out, page.Events...)
		if len(page.Events) < 500 {
			break
		}
	}
	return out, nil
}

func (h *HTTPSources) Gateways(ctx context.Context) ([]Gateway, error) {
	var r struct {
		Gateways []Gateway `json:"gateways"`
	}
	err := h.getJSON(ctx, h.Device, "/v1/gateways", nil, &r)
	return r.Gateways, err
}

func (h *HTTPSources) Stations(ctx context.Context) ([]StationStatus, error) {
	var r struct {
		Stations []StationStatus `json:"stations"`
	}
	err := h.getJSON(ctx, h.Device, "/v1/stations/status", nil, &r)
	return r.Stations, err
}

func (h *HTTPSources) QC(ctx context.Context) (*QCReport, error) {
	var r QCReport
	if err := h.getJSON(ctx, h.QCURL, "/v1/qc/streams", nil, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) SOH(ctx context.Context, station string, from, to time.Time) ([]SOHReading, error) {
	q := url.Values{"station": {station}, "from": {from.UTC().Format(time.RFC3339)}, "to": {to.UTC().Format(time.RFC3339)}}
	res, err := h.get(ctx, h.QCURL, "/v1/qc/soh", q)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	var out []SOHReading
	sc := bufio.NewScanner(res.Body)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	for sc.Scan() {
		var r SOHReading
		if json.Unmarshal(sc.Bytes(), &r) == nil {
			out = append(out, r)
		}
	}
	return out, sc.Err()
}

func (h *HTTPSources) Incidents(ctx context.Context) ([]Incident, error) {
	var r struct {
		Incidents []Incident `json:"incidents"`
	}
	err := h.getJSON(ctx, h.Health, "/v1/incidents/history", nil, &r)
	return r.Incidents, err
}

func (h *HTTPSources) Maintenance(ctx context.Context) ([]Schedule, error) {
	var r struct {
		Schedules []Schedule `json:"schedules"`
	}
	err := h.getJSON(ctx, h.Planner, "/v1/maintenance", nil, &r)
	return r.Schedules, err
}

func (h *HTTPSources) Tasks(ctx context.Context) ([]Task, error) {
	var r struct {
		Tasks []Task `json:"tasks"`
	}
	err := h.getJSON(ctx, h.Planner, "/v1/tasks", nil, &r)
	return r.Tasks, err
}

func (h *HTTPSources) Events(ctx context.Context, catalogue, volcano string, from, to time.Time) ([]CatalogueEvent, error) {
	var r struct {
		Events []CatalogueEvent `json:"events"`
	}
	q := url.Values{"catalogue": {catalogue}, "volcano": {volcano}, "start": {from.UTC().Format(time.RFC3339)}, "end": {to.UTC().Format(time.RFC3339)}, "limit": {"2000"}}
	err := h.getJSON(ctx, h.EventsURL, "/v1/events", q, &r)
	return r.Events, err
}
