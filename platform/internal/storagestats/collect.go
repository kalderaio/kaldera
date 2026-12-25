package storagestats

import (
	"context"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

// Collector measures every configured store. A store that is not configured is still listed, so the console can
// say what is not measured instead of leaving it out.
type Collector struct {
	ClickHouse  *clickhouse.Client // nil: ClickHouse and segments not measured
	PostgresURL string             // empty: PostgreSQL not measured
	ArchiveURL  string             // the wave archive's base URL; empty: not measured
	RegistryURL string             // empty: not measured
	HTTP        *HTTP
}

// Order is the order stores are listed in: by volume in a typical observatory, largest first.
var Order = []string{"archive", "clickhouse", "segments", "registry", "postgres"}

// Collect measures the stores in parallel.
func (c *Collector) Collect(ctx context.Context, now time.Time) []Store {
	out := make([]Store, len(Order))
	var wg sync.WaitGroup
	run := func(i int, ok bool, f func() Store) {
		if !ok {
			out[i] = Store{ID: Order[i], ByDay: []DayBytes{}, Parts: []Part{}}
			return
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			out[i] = f()
		}()
	}
	run(0, c.ArchiveURL != "", func() Store { return c.HTTP.Archive(ctx, c.ArchiveURL, now) })
	run(1, c.ClickHouse != nil, func() Store { return ClickHouse(ctx, c.ClickHouse, now) })
	run(2, c.ClickHouse != nil, func() Store { return Segments(ctx, c.ClickHouse, now) })
	run(3, c.RegistryURL != "", func() Store { return c.HTTP.Registry(ctx, c.RegistryURL, now) })
	run(4, c.PostgresURL != "", func() Store { return Postgres(ctx, c.PostgresURL) })
	wg.Wait()
	return out
}

// Latest keeps the last measurement for the HTTP handler.
type Latest struct {
	Interval time.Duration

	mu     sync.RWMutex
	at     time.Time
	stores []Store
}

func (l *Latest) Set(at time.Time, s []Store) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.at, l.stores = at, s
}

func (l *Latest) View() View {
	l.mu.RLock()
	defer l.mu.RUnlock()
	v := View{Interval: l.Interval.Seconds(), Stores: []Store{}}
	if !l.at.IsZero() {
		at := l.at
		v.At = &at
		v.Stores = append(v.Stores, l.stores...)
	}
	return v
}
