// Command seedlink serves realtime waveforms over SeedLink 3.1 to SeisComP, Swarm and ObsPy.
//
// It reads waveform.mseed.v1 with one reader per partition, starting RING_WINDOW back, so a restart refills the ring.
// It keeps no consumer-group offsets, so instances can run side by side behind a load balancer.
//
// Environment:
//
//	SEEDLINK_ADDR   SeedLink listener, default :18000 (observatory LAN only: SeedLink 3 has no authentication)
//	SEEDLINK_HTTP   health and stats, default :8089
//	KAFKA_BROKERS   default localhost:9092
//	RING_WINDOW     how far back to load on start, default 1h
//	RING_PACKETS    ring capacity in 512-byte packets, default 300000 (about 150 MB)
//	SEEDLINK_TLS_ADDR, SEEDLINK_TLS_CERT, SEEDLINK_TLS_KEY  optional TLS listener (convention :18500) for other
//	                regions; requires "AUTH JWT <token>" and shows only the streams the token's principal may read
//	SEEDLINK_TLS_REQUIRE_AUTH  default true
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE   how tokens are verified (the same rules as the HTTP APIs)
//	SEEDLINK_LIVE_MAX  concurrent browser live feeds (GET /v1/live on SEEDLINK_HTTP), default 200
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  the authorization service (internal/authz)
//
// Authenticated sessions are checked when they start and again every minute while they run.
//
// Both listeners serve SeedLink 3 and 4 (clients choose v4 with SLPROTO 4.0). GET /v1/live serves the ring to the
// console as Server-Sent Events with a bearer token (seedlink.LiveHandler).
package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	kafka "github.com/segmentio/kafka-go"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/kafkaconn"
	"github.com/openkaldera/kaldera/platform/internal/seedlink"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/waveform"
)

func main() {
	server.SetupLogging("seedlink")
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	window := dur("RING_WINDOW", time.Hour)
	capacity, err := strconv.Atoi(server.Addr("RING_PACKETS", "300000"))
	if err != nil || capacity < 1000 {
		slog.Error("RING_PACKETS must be at least 1000")
		os.Exit(2)
	}
	ring := seedlink.NewRing(capacity)
	brokers := strings.Split(server.Addr("KAFKA_BROKERS", "localhost:9092"), ",")

	var added, rejected atomic.Int64
	var wg sync.WaitGroup
	partitions, err := readPartitions(ctx, brokers)
	if err != nil {
		slog.Error("kafka partitions", "err", err)
		os.Exit(1)
	}
	for _, p := range partitions {
		wg.Add(1)
		go func(p int) {
			defer wg.Done()
			feed(ctx, brokers, p, window, ring, &added, &rejected)
		}(p)
	}

	ln, err := net.Listen("tcp", server.Addr("SEEDLINK_ADDR", ":18000"))
	if err != nil {
		slog.Error("listen", "err", err)
		os.Exit(1)
	}
	slog.Info("seedlink listening", "addr", ln.Addr(), "partitions", len(partitions), "window", window)
	store, err := auth.FromEnv()
	if err != nil {
		slog.Error("seedlink tokens", "err", err)
		os.Exit(2)
	}
	az, err := authz.FromEnv()
	if err != nil {
		slog.Error("seedlink authorization", "err", err)
		os.Exit(2)
	}
	access := dataaccess.New(az)
	reader := func(ctx context.Context, t auth.Token) (func(string) bool, error) {
		canRead, err := access.LiveToken(ctx, t, "seedlink.streams.read")
		if err != nil {
			return nil, err
		}
		return func(sid string) bool { return !store.Revoked(t) && canRead(dataaccess.StreamID(sid)) }, nil
	}
	srv := &seedlink.Server{Ring: ring, Software: "kaldera", Organization: server.Addr("SEEDLINK_ORGANIZATION", "kaldera")}
	go func() {
		if err := srv.Serve(ctx, ln); err != nil {
			slog.Error("seedlink serve", "err", err)
		}
	}()
	if addr := os.Getenv("SEEDLINK_TLS_ADDR"); addr != "" {
		pair, err := tls.LoadX509KeyPair(os.Getenv("SEEDLINK_TLS_CERT"), os.Getenv("SEEDLINK_TLS_KEY"))
		if err != nil {
			slog.Error("seedlink TLS certificate", "err", err)
			os.Exit(2)
		}
		tsrv := &seedlink.Server{Ring: ring, Software: srv.Software, Organization: srv.Organization,
			RequireAuth: os.Getenv("SEEDLINK_TLS_REQUIRE_AUTH") != "false",
			Authenticate: func(tok string) (func(string) bool, bool) {
				t, ok := store.Verify(tok)
				if !ok {
					return nil, false
				}
				canRead, err := reader(ctx, t)
				if err != nil {
					slog.Warn("seedlink: session refused; authorization unavailable", "principal", t.Principal, "err", err)
					return nil, false
				}
				return canRead, true
			}}
		tln, err := tls.Listen("tcp", addr, &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12})
		if err != nil {
			slog.Error("listen TLS", "err", err)
			os.Exit(1)
		}
		slog.Info("seedlink TLS listening", "addr", tln.Addr())
		go func() {
			if err := tsrv.Serve(ctx, tln); err != nil {
				slog.Error("seedlink TLS serve", "err", err)
			}
		}()
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stats", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"packets_added": added.Load(), "records_rejected": rejected.Load(),
			"stations": len(ring.Stations())})
	})
	liveMax, err := strconv.Atoi(server.Addr("SEEDLINK_LIVE_MAX", "200"))
	if err != nil || liveMax < 1 {
		slog.Error("SEEDLINK_LIVE_MAX must be a positive number")
		os.Exit(2)
	}
	live := seedlink.LiveHandler(ring, func(w http.ResponseWriter, r *http.Request) (func(string) bool, bool) {
		t, ok := store.Require(w, r, func(auth.Token) bool { return true })
		if !ok {
			return nil, false
		}
		canRead, err := reader(r.Context(), t)
		if err != nil {
			dataaccess.Unavailable(w, err)
			return nil, false
		}
		return canRead, true
	})
	slots := make(chan struct{}, liveMax)
	mux.HandleFunc("GET /v1/live", func(w http.ResponseWriter, r *http.Request) {
		select {
		case slots <- struct{}{}:
			defer func() { <-slots }()
			// End the feed when the service stops, so shutdown does not wait for streams that never finish.
			rctx, cancel := context.WithCancel(r.Context())
			defer context.AfterFunc(ctx, cancel)()
			defer cancel()
			live(w, r.WithContext(rctx))
		default:
			w.Header().Set("Retry-After", "10")
			http.Error(w, "too many live feeds; try again shortly", http.StatusServiceUnavailable)
		}
	})
	err = server.RunWith(server.Options{Name: "seedlink", Addr: server.Addr("SEEDLINK_HTTP", ":8089"), Stop: ctx,
		Ready: []server.Check{{Name: "authz", Func: az.Ready}}}, mux)
	stop()
	ring.Close()
	wg.Wait()
	if err != nil {
		slog.Error("http", "err", err)
		os.Exit(1)
	}
}

func readPartitions(ctx context.Context, brokers []string) ([]int, error) {
	for attempt := 0; ; attempt++ {
		dialer, err := kafkaconn.Dialer()
		if err != nil {
			return nil, err
		}
		conn, err := dialer.DialContext(ctx, "tcp", brokers[0])
		if err == nil {
			ps, err := conn.ReadPartitions(waveform.Topic)
			conn.Close()
			if err == nil && len(ps) > 0 {
				out := make([]int, 0, len(ps))
				for _, p := range ps {
					out = append(out, p.ID)
				}
				return out, nil
			}
		}
		if attempt >= 30 || ctx.Err() != nil {
			return nil, errors.New("could not read partitions of " + waveform.Topic)
		}
		time.Sleep(time.Second)
	}
}

// feed reads one partition from window ago and adds every record to the ring.
func feed(ctx context.Context, brokers []string, partition int, window time.Duration, ring *seedlink.Ring, added, rejected *atomic.Int64) {
	dialer, err := kafkaconn.Dialer()
	if err != nil {
		slog.Error("seedlink: kafka", "err", err)
		return
	}
	r := kafka.NewReader(kafka.ReaderConfig{Brokers: brokers, Topic: waveform.Topic, Partition: partition, MinBytes: 1,
		MaxBytes: 10 << 20, Dialer: dialer})
	defer r.Close()
	if err := r.SetOffsetAt(ctx, time.Now().Add(-window)); err != nil {
		slog.Warn("seedlink: could not seek by time; starting at the newest offset", "partition", partition, "err", err)
		_ = r.SetOffset(kafka.LastOffset)
	}
	for {
		m, err := r.ReadMessage(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			// The reader reconnects by itself; never leave a partition unread because of a transient error.
			slog.Warn("seedlink: read failed; retrying", "partition", partition, "err", err)
			time.Sleep(time.Second)
			continue
		}
		n, err := ring.AddRecord(m.Value)
		if err != nil {
			rejected.Add(1)
			continue
		}
		added.Add(int64(n))
	}
}

func dur(key string, def time.Duration) time.Duration {
	if v, err := time.ParseDuration(os.Getenv(key)); err == nil && v > 0 {
		return v
	}
	return def
}
