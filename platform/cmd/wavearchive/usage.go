package main

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
)

// usageCache measures the archive at most every ten minutes: walking a large SDS tree or summing the index is not
// free, and storage grows slowly.
type usageCache struct {
	arc archive.Store

	mu  sync.Mutex
	at  time.Time
	val archive.Usage
}

const usageMaxAge = 10 * time.Minute

func (c *usageCache) get(ctx context.Context) (archive.Usage, error) {
	r, ok := c.arc.(archive.UsageReporter)
	if !ok {
		return archive.Usage{}, errors.New("this archive backend does not report usage")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.at.IsZero() && time.Since(c.at) < usageMaxAge {
		return c.val, nil
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	u, err := r.Usage(ctx)
	if err != nil {
		return u, err
	}
	c.at, c.val = time.Now(), u
	return u, nil
}
