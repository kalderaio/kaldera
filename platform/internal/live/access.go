package live

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

const docTTL = 30 * time.Second

// Places asks the registry what a caller may see, so place visibility is decided in one service. Cached 30s per token.
type Places struct {
	Registry string
	HTTP     *http.Client
	mu       sync.Mutex
	cache    map[[32]byte]cachedDoc
}

type cachedDoc struct {
	doc *wire.NetworkDocument
	at  time.Time
}

func (p *Places) Doc(ctx context.Context, rawToken string) (*wire.NetworkDocument, error) {
	key := sha256.Sum256([]byte(rawToken))
	p.mu.Lock()
	if c, ok := p.cache[key]; ok && time.Since(c.at) < docTTL {
		p.mu.Unlock()
		return c.doc, nil
	}
	p.mu.Unlock()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(p.Registry, "/")+"/v1/network", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+rawToken)
	client := p.HTTP
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("registry: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("registry: %s", resp.Status)
	}
	var doc wire.NetworkDocument
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil {
		return nil, err
	}
	p.mu.Lock()
	if p.cache == nil || len(p.cache) > 1000 {
		p.cache = map[[32]byte]cachedDoc{}
	}
	p.cache[key] = cachedDoc{doc: &doc, at: time.Now()}
	p.mu.Unlock()
	return &doc, nil
}

// watchRequests are what watching a feed needs: viewer on the feed and, when its site is restricted, the site's
// precise location too, as its photographs do.
func watchRequests(f Feed) []authz.Request {
	return []authz.Request{{Permission: "live.feeds.watch", Resource: feedName(f.ID)},
		{Permission: "live.feeds.watchRestricted", Resource: siteName(f.SiteID)}}
}

// restricted is true for a restricted site, and for one the caller's network document does not show.
func restricted(doc *wire.NetworkDocument, siteID string) bool {
	s, ok := siteOf(doc, siteID)
	return !ok || s.Classification == wire.ClassRestricted
}

func siteOf(doc *wire.NetworkDocument, id string) (wire.Site, bool) {
	for _, s := range doc.Sites {
		if s.ID == id {
			return s, true
		}
	}
	return wire.Site{}, false
}

func assetOf(doc *wire.NetworkDocument, id string) (wire.Asset, bool) {
	for _, a := range doc.Assets {
		if a.ID == id {
			return a, true
		}
	}
	return wire.Asset{}, false
}
