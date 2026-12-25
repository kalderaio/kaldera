package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/archive"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
)

func TestPrepareIndexRefusesUnknownModeAtOnce(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer srv.Close()
	s3 := &archive.S3{Idx: &archive.CHIndex{DB: clickhouse.New(srv.URL, "u", "p")}}
	if err := prepareIndex(context.Background(), s3, "migrate"); err == nil {
		t.Fatal("unknown mode accepted")
	}
	if calls.Load() != 0 {
		t.Fatal("an unknown mode reached ClickHouse")
	}
}

// In check mode the archiver waits for the migration Job rather than exiting, and stops waiting when told to stop.
func TestPrepareIndexCheckWaitsUntilStopped(t *testing.T) {
	var calls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
	defer srv.Close()
	s3 := &archive.S3{Idx: &archive.CHIndex{DB: clickhouse.New(srv.URL, "u", "p")}}
	ctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
	defer cancel()
	if err := prepareIndex(ctx, s3, "check"); err == nil {
		t.Fatal("check passed with every migration pending")
	}
	if calls.Load() < 2 {
		t.Fatalf("no retry: %d requests", calls.Load())
	}
}
