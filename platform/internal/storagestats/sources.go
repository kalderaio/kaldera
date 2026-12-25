package storagestats

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Postgres sizes every database a monitoring role can see (pg_monitor). PostgreSQL rows carry no common time, so it
// has no growth per day.
func Postgres(ctx context.Context, url string) Store {
	s := Store{ID: "postgres", Configured: true, ByDay: []DayBytes{}, Parts: []Part{}}
	conn, err := pgx.Connect(ctx, url)
	if err != nil {
		s.Error = err.Error()
		return s
	}
	defer conn.Close(context.Background())
	rs, err := conn.Query(ctx, `SELECT datname, pg_database_size(datname) FROM pg_database WHERE datallowconn AND NOT datistemplate`)
	if err != nil {
		s.Error = err.Error()
		return s
	}
	defer rs.Close()
	for rs.Next() {
		var p Part
		if err := rs.Scan(&p.Name, &p.Bytes); err != nil {
			s.Error = err.Error()
			return s
		}
		s.Parts = append(s.Parts, p)
		s.Bytes += p.Bytes
		s.Items++
	}
	if err := rs.Err(); err != nil {
		s.Error = err.Error()
	}
	sortParts(s.Parts)
	return s
}

// HTTP reads the stores other services own.
type HTTP struct {
	Client *http.Client
	Token  string
}

func (h *HTTP) get(ctx context.Context, url string, v any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	if h.Token != "" {
		req.Header.Set("Authorization", "Bearer "+h.Token)
	}
	resp, err := h.Client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s: HTTP %d", url, resp.StatusCode)
	}
	return json.NewDecoder(resp.Body).Decode(v)
}

// Archive reads the waveform archive's own report (wavearchive GET /v1/usage): per network and per day of data,
// with the disk it is on when it is a filesystem.
func (h *HTTP) Archive(ctx context.Context, base string, now time.Time) Store {
	s := Store{ID: "archive", Configured: true, ByDay: []DayBytes{}, Parts: []Part{}}
	var u struct {
		Backend   string           `json:"backend"`
		Bytes     int64            `json:"bytes"`
		Files     int64            `json:"files"`
		ByNetwork map[string]int64 `json:"by_network"`
		ByDay     map[string]int64 `json:"by_day"`
		Disk      *Disk            `json:"disk"`
	}
	if err := h.get(ctx, strings.TrimRight(base, "/")+"/v1/usage", &u); err != nil {
		s.Error = err.Error()
		return s
	}
	s.Bytes, s.Items, s.Disk = u.Bytes, u.Files, u.Disk
	for net, b := range u.ByNetwork {
		s.Parts = append(s.Parts, Part{Name: net, Bytes: b})
	}
	sortParts(s.Parts)
	s.ByDay, s.GrowthPerDay = Days(u.ByDay, now)
	return s
}

// Registry sums the registry's attachments (photos, videos, documents, surveys) by kind and by upload day. Blobs
// are stored by content, so a file attached twice is counted once in the total.
func (h *HTTP) Registry(ctx context.Context, base string, now time.Time) Store {
	s := Store{ID: "registry", Configured: true, ByDay: []DayBytes{}, Parts: []Part{}}
	var doc struct {
		Attachments []struct {
			Kind     string `json:"kind"`
			Size     int64  `json:"size"`
			SHA256   string `json:"sha256"`
			Uploaded string `json:"uploaded"`
		} `json:"attachments"`
	}
	if err := h.get(ctx, strings.TrimRight(base, "/")+"/v1/network", &doc); err != nil {
		s.Error = err.Error()
		return s
	}
	seen := map[string]bool{}
	parts := map[string]*Part{}
	byDay := map[string]int64{}
	for _, a := range doc.Attachments {
		if a.SHA256 != "" && seen[a.SHA256] {
			continue
		}
		seen[a.SHA256] = true
		p := parts[a.Kind]
		if p == nil {
			p = &Part{Name: a.Kind}
			parts[a.Kind] = p
		}
		p.Bytes += a.Size
		p.Items++
		s.Bytes += a.Size
		s.Items++
		if t, err := time.Parse(time.RFC3339Nano, a.Uploaded); err == nil {
			byDay[t.UTC().Format(time.DateOnly)] += a.Size
		}
	}
	for _, p := range parts {
		s.Parts = append(s.Parts, *p)
	}
	sortParts(s.Parts)
	s.ByDay, s.GrowthPerDay = Days(byDay, now)
	return s
}
