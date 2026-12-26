package planner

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
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

// Registry is what the planner needs from the registry: which stations, places, assets and instruments exist, and
// a way to add a maintenance entry to an object's record.
type Registry interface {
	Index(ctx context.Context) (*RegistryIndex, error)
	// RecordWork adds an entry to the record of the registry object, as the person whose token it is, and returns
	// the entry's id.
	RecordWork(ctx context.Context, token, objectType, objectID string, e WorkEntry) (string, error)
}

type RegistryIndex struct {
	// Stations maps a station code to its site.
	Stations map[string]string
	Sites    map[string]RegistrySite
	// Assets holds assets and instruments by id; Type tells which.
	Assets map[string]RegistryAsset
}

type RegistrySite struct {
	ID, Kind, Code, Name string
}

type RegistryAsset struct {
	ID, Type, Kind, SiteID, Label string
}

type WorkEntry struct {
	Summary     string `json:"summary"`
	Detail      string `json:"detail,omitempty"`
	PerformedAt string `json:"performed_at,omitempty"`
	PerformedBy string `json:"performed_by,omitempty"`
	WorkType    string `json:"work_type,omitempty"`
	Concerns    string `json:"concerns,omitempty"`
}

var (
	ErrRegistryForbidden   = errors.New("registry: forbidden")
	ErrRegistryUnavailable = errors.New("registry: unavailable")
)

// registryWorkTypes are the registry's kinds of maintenance work.
var registryWorkTypes = []string{"inspection", "repair", "replacement", "calibration", "cleaning", "renovation", "installation", "other"}

// HTTPRegistry reads the registry's network document with the planner's own service token and keeps it for TTL.
type HTTPRegistry struct {
	URL string
	// TokenFile holds the planner's service token; it is read on every refresh, so it may be rotated.
	TokenFile string
	HTTP      *http.Client
	TTL       time.Duration

	mu    sync.Mutex
	index *RegistryIndex
	at    time.Time
}

func (r *HTTPRegistry) client() *http.Client {
	if r.HTTP != nil {
		return r.HTTP
	}
	return &http.Client{Timeout: 10 * time.Second}
}

func readToken(file string) (string, error) {
	if file == "" {
		return "", errors.New("no token file")
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(b)), nil
}

func (r *HTTPRegistry) Index(ctx context.Context) (*RegistryIndex, error) {
	ttl := r.TTL
	if ttl == 0 {
		ttl = time.Minute
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.index != nil && time.Since(r.at) < ttl {
		return r.index, nil
	}
	tok, err := readToken(r.TokenFile)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrRegistryUnavailable, err)
	}
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(r.URL, "/")+"/v1/network", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	res, err := r.client().Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrRegistryUnavailable, err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%w: network: %s", ErrRegistryUnavailable, res.Status)
	}
	var doc struct {
		Sites []struct {
			ID, Kind, Code string
			DisplayName    string `json:"display_name"`
		}
		Assets []struct {
			ID, Kind, Model string
			Tag             string `json:"asset_tag"`
			SiteID          string `json:"site_id"`
		}
		Instruments []struct {
			ID, Kind, Model string
			SiteID          string `json:"site_id"`
		}
	}
	if err := json.NewDecoder(res.Body).Decode(&doc); err != nil {
		return nil, fmt.Errorf("%w: network: %v", ErrRegistryUnavailable, err)
	}
	idx := &RegistryIndex{Stations: map[string]string{}, Sites: map[string]RegistrySite{}, Assets: map[string]RegistryAsset{}}
	for _, s := range doc.Sites {
		idx.Sites[s.ID] = RegistrySite{ID: s.ID, Kind: s.Kind, Code: s.Code, Name: s.DisplayName}
		if s.Kind == "station" && s.Code != "" {
			idx.Stations[s.Code] = s.ID
		}
	}
	for _, a := range doc.Assets {
		idx.Assets[a.ID] = RegistryAsset{ID: a.ID, Type: "asset", Kind: a.Kind, SiteID: a.SiteID, Label: a.Tag + " · " + a.Model}
	}
	for _, i := range doc.Instruments {
		idx.Assets[i.ID] = RegistryAsset{ID: i.ID, Type: "instrument", Kind: i.Kind, SiteID: i.SiteID, Label: i.Model}
	}
	r.index, r.at = idx, time.Now()
	return idx, nil
}

func (r *HTTPRegistry) RecordWork(ctx context.Context, token, objectType, objectID string, e WorkEntry) (string, error) {
	body, _ := json.Marshal(struct {
		Kind string `json:"kind"`
		WorkEntry
	}{"maintenance", e})
	u := fmt.Sprintf("%s/v1/objects/%s/%s/events", strings.TrimRight(r.URL, "/"), url.PathEscape(objectType), url.PathEscape(objectID))
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, u, bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	res, err := r.client().Do(req)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrRegistryUnavailable, err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<16))
	switch {
	case res.StatusCode == http.StatusCreated || res.StatusCode == http.StatusOK:
		var out struct{ ID string }
		_ = json.Unmarshal(b, &out)
		return out.ID, nil
	case res.StatusCode == http.StatusForbidden || res.StatusCode == http.StatusUnauthorized:
		return "", ErrRegistryForbidden
	case res.StatusCode >= 500:
		return "", fmt.Errorf("%w: %s", ErrRegistryUnavailable, res.Status)
	}
	return "", fmt.Errorf("registry: %s: %s", res.Status, strings.TrimSpace(string(b)))
}

// index asks the registry for what exists; a registry that cannot answer refuses the change, since a reference
// that cannot be checked could name nothing.
func (c *call) index() *RegistryIndex {
	if c.s.Registry == nil {
		return nil
	}
	idx, err := c.s.Registry.Index(c.Ctx())
	if err != nil {
		api.Refuse(apierr.PlannerRegistryUnavailable, "the registry cannot be reached to check stations, places and equipment")
	}
	return idx
}

// checkRefs refuses stations, sites and assets the registry does not know, for the fields a body sets.
func (c *call) checkRefs(b map[string]any) {
	var idx *RegistryIndex
	for _, key := range []string{"stations", "sites", "assets"} {
		v, ok := b[key]
		if !ok || v == nil {
			continue
		}
		ids, _ := stringList(b, key)
		if len(ids) == 0 {
			continue
		}
		if idx == nil {
			if idx = c.index(); idx == nil {
				return
			}
		}
		for _, id := range ids {
			switch key {
			case "stations":
				if _, ok := idx.Stations[id]; !ok {
					api.BadField("stations", "stations: %s is not a station in the registry", id)
				}
			case "sites":
				if _, ok := idx.Sites[id]; !ok {
					api.BadField("sites", "sites: %s is not a place in the registry", id)
				}
			case "assets":
				if _, ok := idx.Assets[id]; !ok {
					api.BadField("assets", "assets: %s is not an asset or instrument in the registry", id)
				}
			}
		}
	}
}

// registryTarget is the registry object a schedule's visits are recorded on: its asset, or its place (naming the
// instrument the work concerns).
func registryTarget(idx *RegistryIndex, sch *Schedule) (objectType, objectID, concerns string) {
	if sch.AssetID != "" && idx != nil {
		if a, ok := idx.Assets[sch.AssetID]; ok && a.Type == "asset" {
			return "asset", a.ID, ""
		}
	}
	if sch.SiteID != "" {
		return "site", sch.SiteID, sch.AssetID
	}
	return "", "", ""
}
