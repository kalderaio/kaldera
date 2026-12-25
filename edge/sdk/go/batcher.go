package sdk

import (
	"context"
	"sync"
	"time"
)

// Batcher groups readings into requests and keeps them while the agent restarts. Memory is bounded: past MaxPending
// the oldest readings are dropped and counted, because a program on a station must never grow without limit.
type Batcher struct {
	Client     *Client
	MaxBatch   int           // default 500
	Interval   time.Duration // default 1 s
	MaxPending int           // default 100 000
	// OnError sees refusals that retrying cannot fix (an unknown channel); those readings are dropped.
	OnError func(error, []Observation)

	mu      sync.Mutex
	pending []Observation
	head    uint64 // position of pending[0] among every reading ever added
	dropped uint64
	wake    chan struct{}
}

func (b *Batcher) defaults() {
	if b.MaxBatch <= 0 {
		b.MaxBatch = 500
	}
	if b.Interval <= 0 {
		b.Interval = time.Second
	}
	if b.MaxPending <= 0 {
		b.MaxPending = 100_000
	}
	if b.wake == nil {
		b.wake = make(chan struct{}, 1)
	}
}

func (b *Batcher) Add(obs ...Observation) {
	b.mu.Lock()
	b.defaults()
	b.pending = append(b.pending, obs...)
	if over := len(b.pending) - b.MaxPending; over > 0 {
		b.pending = append(b.pending[:0:0], b.pending[over:]...)
		b.head += uint64(over)
		b.dropped += uint64(over)
	}
	full := len(b.pending) >= b.MaxBatch
	b.mu.Unlock()
	if full {
		select {
		case b.wake <- struct{}{}:
		default:
		}
	}
}

// Dropped is how many readings were discarded because the agent was away too long.
func (b *Batcher) Dropped() uint64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.dropped
}

func (b *Batcher) Pending() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.pending)
}

// Run sends until ctx ends, then makes one last attempt to send what is left.
func (b *Batcher) Run(ctx context.Context) {
	b.mu.Lock()
	b.defaults()
	b.mu.Unlock()
	t := time.NewTicker(b.Interval)
	defer t.Stop()
	wait := time.Duration(0)
	for {
		select {
		case <-ctx.Done():
			final, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			for b.flush(final) == nil && b.Pending() > 0 {
			}
			cancel()
			return
		case <-t.C:
		case <-b.wake:
		}
		if wait > 0 {
			select {
			case <-ctx.Done():
				continue
			case <-time.After(wait):
			}
		}
		for {
			err := b.flush(ctx)
			if err != nil {
				wait = min(max(2*wait, 250*time.Millisecond), 30*time.Second)
				break
			}
			wait = 0
			if b.Pending() < b.MaxBatch {
				break
			}
		}
	}
}

// flush sends one batch. A retryable failure keeps the batch at the front for the next attempt.
func (b *Batcher) flush(ctx context.Context) error {
	b.mu.Lock()
	n := min(len(b.pending), b.MaxBatch)
	batch := append([]Observation(nil), b.pending[:n]...)
	sentEnd := b.head + uint64(n)
	b.mu.Unlock()
	if n == 0 {
		return nil
	}
	err := b.Client.Observe(ctx, batch...)
	if err != nil && Retryable(err) {
		return err
	}
	b.mu.Lock()
	if sentEnd > b.head {
		done := int(min(sentEnd-b.head, uint64(len(b.pending))))
		b.pending = b.pending[done:]
		b.head += uint64(done)
	}
	b.mu.Unlock()
	if err != nil && b.OnError != nil {
		b.OnError(err, batch)
	}
	return nil
}
