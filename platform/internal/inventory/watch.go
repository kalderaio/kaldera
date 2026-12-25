package inventory

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"
)

// Client reads the stream inventory from the registry service (GET /v1/inventory).
type Client struct {
	URL   string
	Token string
	HTTP  *http.Client

	etag string
}

// errNotModified means the inventory is the one read last.
var errNotModified = errors.New("inventory: not modified")

// Fetch reads the inventory, or returns errNotModified when it has not changed since the last read.
func (c *Client) Fetch(ctx context.Context) (*Inventory, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.URL, "/")+"/v1/inventory", nil)
	if err != nil {
		return nil, err
	}
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	if c.etag != "" {
		req.Header.Set("If-None-Match", c.etag)
	}
	hc := c.HTTP
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	resp, err := hc.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusNotModified:
		return nil, errNotModified
	case http.StatusOK:
	default:
		return nil, fmt.Errorf("registry inventory: HTTP %d", resp.StatusCode)
	}
	var inv Inventory
	if err := json.NewDecoder(io.LimitReader(resp.Body, 256<<20)).Decode(&inv); err != nil {
		return nil, err
	}
	if err := inv.Check(); err != nil {
		return nil, err
	}
	c.etag = resp.Header.Get("ETag")
	return &inv, nil
}

// Follow passes the registry's inventory to fn now and after every change, until ctx ends. Until the first read
// succeeds it retries every 5 s; then it checks every interval. When the registry cannot be read, or serves an
// inventory that does not check, the last good one is kept.
func (c *Client) Follow(ctx context.Context, every time.Duration, fn func(*Inventory)) {
	loaded, failing := false, false
	for {
		inv, err := c.Fetch(ctx)
		switch {
		case errors.Is(err, errNotModified):
			failing = false
		case err != nil:
			if !failing && ctx.Err() == nil {
				if loaded {
					slog.Warn("inventory: registry not read; keeping the inventory already loaded", "err", err)
				} else {
					slog.Warn("inventory: registry not read yet; retrying", "err", err)
				}
			}
			failing = true
		default:
			if failing || !loaded {
				slog.Info("inventory: read from the registry", "networks", len(inv.Networks))
			}
			loaded, failing = true, false
			fn(inv)
		}
		wait := every
		if !loaded {
			wait = 5 * time.Second
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// FollowFromEnv follows the registry named by INVENTORY_REGISTRY_URL with INVENTORY_REGISTRY_TOKEN (a token that
// may read the inventory) every INVENTORY_REGISTRY_INTERVAL (default 30s), in the background. It fails when no
// registry is configured.
func FollowFromEnv(ctx context.Context, fn func(*Inventory)) error {
	url := os.Getenv("INVENTORY_REGISTRY_URL")
	if url == "" {
		return errors.New("INVENTORY_REGISTRY_URL is required: the stream inventory is read from the registry")
	}
	every, err := time.ParseDuration(os.Getenv("INVENTORY_REGISTRY_INTERVAL"))
	if err != nil || every < time.Second {
		every = 30 * time.Second
	}
	token := os.Getenv("INVENTORY_REGISTRY_TOKEN")
	if f := os.Getenv("INVENTORY_REGISTRY_TOKEN_FILE"); f != "" && token == "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return err
		}
		token = strings.TrimSpace(string(b))
	}
	slog.Info("inventory: following the registry", "url", url, "every", every)
	go (&Client{URL: url, Token: token}).Follow(ctx, every, fn)
	return nil
}
