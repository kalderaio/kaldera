package fleet

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

// StationStatus is one row of the device service's GET /v1/stations/status.
type StationStatus struct {
	StationID    string                 `json:"station_id"`
	Status       string                 `json:"status"`
	AgentVersion string                 `json:"agent_version"`
	Components   []wire.ComponentHealth `json:"components"`
	Platform     string                 `json:"platform"`
	Flavor       string                 `json:"flavor"`
	Update       *wire.UpdateStatus     `json:"update"`
	Programs     []wire.ProgramStatus   `json:"programs"`
	// DesiredPrograms are the programs its desired state names.
	DesiredPrograms []wire.ProgramSpec `json:"desired_programs"`
}

func (s StationStatus) Online() bool { return s.Status == "online" }

// AgentFlavor is the flavor the station's agent reported; an agent that reports none is the standard one.
func (s StationStatus) AgentFlavor() string { return cmp.Or(s.Flavor, release.Standard) }

func (s StationStatus) Healthy() bool {
	for _, c := range s.Components {
		if !c.OK {
			return false
		}
	}
	return true
}

// Device is what the controller needs from the device service.
type Device interface {
	Stations(ctx context.Context) ([]StationStatus, error)
	// SetAgent sets the agent build of a station's desired state; nil clears it.
	SetAgent(ctx context.Context, station string, agent *wire.AgentRelease) error
	// SetProgram sets one program of a station's desired state; nil removes it.
	SetProgram(ctx context.Context, station, name string, spec *wire.ProgramSpec) error
}

// DeviceClient calls the device service with an admin token.
type DeviceClient struct {
	URL   string
	Token string
	HTTP  *http.Client
}

func (c *DeviceClient) do(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.URL, "/")+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode/100 != 2 {
		err := fmt.Errorf("device service: %s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(b)))
		if resp.StatusCode == http.StatusNotFound {
			err = fmt.Errorf("%w: %w", ErrNotFound, err)
		}
		return nil, err
	}
	return b, nil
}

func (c *DeviceClient) Stations(ctx context.Context) ([]StationStatus, error) {
	b, err := c.do(ctx, http.MethodGet, "/v1/stations/status", nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		Stations []StationStatus `json:"stations"`
	}
	if err := json.Unmarshal(b, &out); err != nil {
		return nil, fmt.Errorf("device service: station status: %w", err)
	}
	return out.Stations, nil
}

func (c *DeviceClient) SetAgent(ctx context.Context, station string, agent *wire.AgentRelease) error {
	body, err := json.Marshal(agent)
	if err != nil {
		return err
	}
	_, err = c.do(ctx, http.MethodPut, "/v1/stations/"+url.PathEscape(station)+"/desired-state/agent", body)
	return err
}

func (c *DeviceClient) SetProgram(ctx context.Context, station, name string, spec *wire.ProgramSpec) error {
	body, err := json.Marshal(spec)
	if err != nil {
		return err
	}
	_, err = c.do(ctx, http.MethodPut, "/v1/stations/"+url.PathEscape(station)+"/desired-state/programs/"+url.PathEscape(name), body)
	return err
}
