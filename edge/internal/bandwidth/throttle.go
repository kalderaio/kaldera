package bandwidth

import (
	"context"
	"io"
	"sync"
	"time"
)

const chunk = 32 << 10

// Throttle is shared by every throttled upload, so together they stay under Rate. A nil Throttle passes reads through.
type Throttle struct {
	Rate float64     // bytes per second; 0 is unlimited
	Busy func() bool // while true, uploads pause between chunks

	mu     sync.Mutex
	tokens float64
	last   time.Time
	now    func() time.Time
	sleep  func(context.Context, time.Duration) error
}

func (t *Throttle) clock() time.Time {
	if t.now != nil {
		return t.now()
	}
	return time.Now()
}

func (t *Throttle) wait(ctx context.Context, d time.Duration) error {
	if t.sleep != nil {
		return t.sleep(ctx, d)
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// Timeout is how long an upload of size bytes may take: three times its time at Rate plus 10 minutes, at least 30.
func (t *Throttle) Timeout(size int64) time.Duration {
	d := 30 * time.Minute
	if t == nil || t.Rate <= 0 {
		return d
	}
	return max(d, time.Duration(3*float64(size)/t.Rate*float64(time.Second))+10*time.Minute)
}

// Reader wraps an upload body. Reads stop with ctx's error once it is done.
func (t *Throttle) Reader(ctx context.Context, r io.Reader) io.Reader {
	if t == nil || (t.Rate <= 0 && t.Busy == nil) {
		return r
	}
	return &reader{ctx: ctx, r: r, t: t}
}

type reader struct {
	ctx context.Context
	r   io.Reader
	t   *Throttle
}

func (r *reader) Read(p []byte) (int, error) {
	if len(p) > chunk {
		p = p[:chunk]
	}
	for r.t.Busy != nil && r.t.Busy() {
		if err := r.t.wait(r.ctx, time.Second); err != nil {
			return 0, err
		}
	}
	n, err := r.r.Read(p)
	if n > 0 {
		if werr := r.t.take(r.ctx, n); werr != nil {
			return n, werr
		}
	}
	return n, err
}

// take spends n bytes of tokens, waiting while the bucket is in debt. The bucket holds at most a quarter second's
// worth (one chunk at least), so an idle link does not let a burst through.
func (t *Throttle) take(ctx context.Context, n int) error {
	if t.Rate <= 0 {
		return nil
	}
	t.mu.Lock()
	now := t.clock()
	burst := max(t.Rate/4, chunk)
	if t.last.IsZero() {
		t.tokens = burst
	} else {
		t.tokens = min(burst, t.tokens+now.Sub(t.last).Seconds()*t.Rate)
	}
	t.last = now
	t.tokens -= float64(n)
	var d time.Duration
	if t.tokens < 0 {
		d = time.Duration(-t.tokens / t.Rate * float64(time.Second))
	}
	t.mu.Unlock()
	if d <= 0 {
		return nil
	}
	return t.wait(ctx, d)
}
