package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/health"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/storagestats"
)

// startStorage measures the platform's stores every STORAGE_INTERVAL. Each store is optional:
//
//	CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD   ClickHouse tables and the segment index
//	STORAGE_POSTGRES_URL                                   PostgreSQL databases (a pg_monitor role)
//	HEALTH_ARCHIVE_URL, HEALTH_REGISTRY_URL                the wave archive and registry files, over HTTP
func startStorage(ctx context.Context, w health.Wiring, token string) *storagestats.Latest {
	interval, err := time.ParseDuration(server.Addr("STORAGE_INTERVAL", "5m"))
	if err != nil || interval < 30*time.Second {
		interval = 5 * time.Minute
	}
	col := &storagestats.Collector{
		PostgresURL: os.Getenv("STORAGE_POSTGRES_URL"),
		ArchiveURL:  w.ArchiveURL,
		RegistryURL: w.RegistryURL,
		HTTP:        &storagestats.HTTP{Client: &http.Client{Timeout: 90 * time.Second}, Token: token},
	}
	if u := os.Getenv("CLICKHOUSE_URL"); u != "" {
		pw := server.Addr("CLICKHOUSE_PASSWORD", "kaldera-dev")
		must(server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw))
		col.ClickHouse = clickhouse.New(u, server.Addr("CLICKHOUSE_USER", "kaldera"), pw)
	}
	latest := &storagestats.Latest{Interval: interval}
	go func() {
		for {
			cctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
			now := time.Now().UTC()
			stores := col.Collect(cctx, now)
			cancel()
			for _, s := range stores {
				if s.Error != "" {
					slog.Warn("storage measurement failed", "store", s.ID, "err", s.Error)
				}
			}
			latest.Set(now, stores)
			select {
			case <-ctx.Done():
				return
			case <-time.After(interval):
			}
		}
	}()
	return latest
}
