package main

import (
	"context"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
)

// markWindow bounds the index scan behind GET /v1/watermarks: streams silent for longer are not listed.
const markWindow = 24 * time.Hour

// markCache serves the watermarks from the index, shared by every replica, at most once per markMaxAge: the console
// and the health service poll every few seconds.
type markCache struct {
	src archive.MarkLister

	mu  sync.Mutex
	at  time.Time
	val []waveform.Watermark
}

const markMaxAge = 5 * time.Second

func (c *markCache) get(ctx context.Context) ([]waveform.Watermark, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.at.IsZero() && time.Since(c.at) < markMaxAge {
		return c.val, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	now := time.Now().UTC()
	ms, err := c.src.Marks(ctx, now.Add(-markWindow))
	if err != nil {
		return nil, err
	}
	c.at, c.val = now, watermarksFromMarks(ms)
	return c.val, nil
}

func watermarksFromMarks(ms []archive.Mark) []waveform.Watermark {
	out := make([]waveform.Watermark, 0, len(ms))
	for _, m := range ms {
		w := waveform.Watermark{SID: m.SID, Records: m.Records, Samples: m.Samples, LastEnd: m.LastEnd,
			LastArrival: m.LastStored}
		if !m.LastStored.IsZero() {
			w.LatencySec = m.LastStored.Sub(m.LastEnd).Seconds()
		}
		out = append(out, w)
	}
	return out
}
