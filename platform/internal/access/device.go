package access

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// StationStatus is what station sessions need from a row of the device service's GET /v1/stations/status.
type StationStatus struct {
	StationID           string                    `json:"station_id"`
	Status              string                    `json:"status"`
	DesiredRemoteAccess *wire.RemoteAccessRequest `json:"desired_remote_access"`
	RemoteAccess        *wire.RemoteAccessStatus  `json:"remote_access"`
}

// DeviceClient calls the device service as the access service, which may read station status and set desired
// states.
type DeviceClient struct {
	URL   string
	Token string
	HTTP  *http.Client
}

func (c *DeviceClient) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil || method == http.MethodPut {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(c.URL, "/")+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("device service: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	if err != nil {
		return fmt.Errorf("device service: %w", err)
	}
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("device service: %s %s: %d %s", method, path, resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

// Station returns the station's status row; found is false when the device service does not know it.
func (c *DeviceClient) Station(ctx context.Context, id string) (st StationStatus, found bool, err error) {
	var out struct {
		Stations []StationStatus `json:"stations"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/stations/status", nil, &out); err != nil {
		return StationStatus{}, false, err
	}
	for _, s := range out.Stations {
		if s.StationID == id {
			return s, true, nil
		}
	}
	return StationStatus{}, false, nil
}

// SetRemoteAccess sets the station's desired remote access session; nil ends it.
func (c *DeviceClient) SetRemoteAccess(ctx context.Context, station string, r *wire.RemoteAccessRequest) error {
	return c.do(ctx, http.MethodPut, "/v1/stations/"+url.PathEscape(station)+"/desired-state/remote-access", r, nil)
}
