package fdsnws

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

// Remote is one other region's FDSN web services, for the federated query.
type Remote struct {
	URL   string `json:"url"`   // base, e.g. https://fdsnws.id-obs1.kaldera.wan
	Token string `json:"token"` // a token of that region with read access to what is federated
	// Format is how its inventory is harvested: "" for a kaldera region (GET /v1/inventory), "stationxml" for a
	// partner that runs any FDSN station service (level=response).
	Format string `json:"format,omitempty"`
}

// HTTPRemotes fetches stored records from other regions' dataselect, as miniSEED 3 so they arrive exactly as stored.
type HTTPRemotes struct {
	Regions map[string]Remote
	Client  *http.Client
}

// LoadRemotes reads {"<region>": {"url": ..., "token": ...}} and trusts caFile (the national federation CA), or the
// system roots when it is empty.
func LoadRemotes(path, caFile string) (*HTTPRemotes, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	rs := &HTTPRemotes{Regions: map[string]Remote{}}
	if err := json.Unmarshal(b, &rs.Regions); err != nil {
		return nil, fmt.Errorf("fdsnws: %s: %w", path, err)
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("fdsnws: no certificates in %s", caFile)
		}
		tr.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	rs.Client = &http.Client{Transport: tr, Timeout: 2 * time.Minute}
	return rs, nil
}

// Fetch implements RemoteFetcher.
func (h *HTTPRemotes) Fetch(ctx context.Context, region, sid string, start, end time.Time) ([]*mseed3.Record, error) {
	raw, err := h.FetchRaw(ctx, region, sid, start, end)
	if err != nil {
		return nil, err
	}
	out := make([]*mseed3.Record, 0, len(raw))
	for _, p := range raw {
		rec, _, err := mseed3.Decode(p)
		if err != nil {
			return nil, fmt.Errorf("%s returned a damaged record: %w", region, err)
		}
		out = append(out, rec)
	}
	return out, nil
}

// FetchRaw returns the stream's records exactly as the home region stores them (for archive replication, where a
// re-encoded record could differ in bytes and look like a conflict).
func (h *HTTPRemotes) FetchRaw(ctx context.Context, region, sid string, start, end time.Time) ([][]byte, error) {
	rem, ok := h.Regions[region]
	if !ok {
		return nil, fmt.Errorf("no route to region %s", region)
	}
	n, err := mseed3.ParseSID(sid)
	if err != nil {
		return nil, err
	}
	loc := n.Location
	if loc == "" {
		loc = "--"
	}
	q := url.Values{"network": {n.Network}, "station": {n.Station}, "location": {loc}, "channel": {n.Channel},
		"starttime": {start.UTC().Format("2006-01-02T15:04:05.000000")}, "endtime": {end.UTC().Format("2006-01-02T15:04:05.000000")},
		"format": {"miniseed3"}, "nodata": {"404"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(rem.URL, "/")+"/fdsnws/dataselect/1/query?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	if rem.Token != "" {
		req.Header.Set("Authorization", "Bearer "+rem.Token)
	}
	resp, err := h.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusNoContent, http.StatusNotFound:
		return nil, nil
	default:
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("%s dataselect: %d %s", region, resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, MaxResponseBytes+1))
	if err != nil {
		return nil, err
	}
	if len(body) > MaxResponseBytes {
		return nil, errors.New("remote result too large")
	}
	parts, err := mseed3.Split(body)
	if err != nil {
		return nil, err
	}
	out := make([][]byte, 0, len(parts))
	for _, p := range parts {
		rec, _, err := mseed3.Decode(p)
		if err != nil {
			return nil, fmt.Errorf("%s returned a damaged record: %w", region, err)
		}
		if rec.SID == sid { // only what was asked for
			out = append(out, p)
		}
	}
	return out, nil
}
