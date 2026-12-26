// Package server runs a platform HTTP service: timeouts, health and readiness probes, panic recovery, request IDs,
// structured logs and graceful shutdown.
//
//	GET /healthz  liveness; never checks dependencies, so a database outage does not restart every replica at once
//	GET /readyz   readiness; 200 only when every check passes and the service is not shutting down
//	GET /version  {release, commit, inputs, details}: the platform release this pod runs (KALDERA_RELEASE), the commit
//	              and build-inputs hash its image was built from, and the service's Options.Details
//
// Every response to /readyz and /version carries the Kaldera-Release and Kaldera-Commit headers.
//
// On SIGINT or SIGTERM /readyz turns 503, the service waits DrainDelay so load balancers stop routing to it, then
// lets in-flight requests finish within ShutdownTimeout.
//
// Environment:
//
//	LOG_FORMAT             text (default) or json
//	LOG_LEVEL              debug, info (default), warn, error
//	SHUTDOWN_DRAIN_DELAY   default 0s; set to a few seconds behind a load balancer
//	SHUTDOWN_TIMEOUT       default 20s
//	KALDERA_ENV            "production" enables the dev-secret guard (see RefuseDevSecret)
package server

import (
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/version"
	"github.com/openkaldera/kaldera/shared/devicetls"
)

// Addr returns the value of env, or def when the variable is unset.
func Addr(env, def string) string {
	if v := os.Getenv(env); v != "" {
		return v
	}
	return def
}

// Check is one readiness dependency.
type Check struct {
	Name string
	Func func(ctx context.Context) error
}

type Options struct {
	Name            string
	Addr            string
	Ready           []Check
	ShutdownTimeout time.Duration
	DrainDelay      time.Duration
	// Stop, when set, is cancelled instead of waiting for a signal.
	Stop context.Context
	// TLSAddr and TLS, when both set, serve the same handler on a second listener: the device mTLS listener.
	// Requests on it carry r.TLS with the verified client certificate.
	TLSAddr string
	TLS     *tls.Config
	// Details, when set, adds the service's own facts to /version.
	Details func() map[string]string
}

// Run serves mux on addr until SIGINT or SIGTERM, with no readiness checks beyond "not shutting down".
func Run(name, addr string, mux *http.ServeMux) error {
	return RunWith(Options{Name: name, Addr: addr}, mux)
}

func RunWith(o Options, mux *http.ServeMux) error {
	if o.ShutdownTimeout <= 0 {
		o.ShutdownTimeout = envDuration("SHUTDOWN_TIMEOUT", 20*time.Second)
	}
	if o.DrainDelay <= 0 {
		o.DrainDelay = envDuration("SHUTDOWN_DRAIN_DELAY", 0)
	}
	var draining atomic.Bool
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	build := version.Get()
	stamp := func(w http.ResponseWriter) {
		w.Header().Set(version.Header, build.Release)
		w.Header().Set(version.CommitHeader, build.Commit)
	}
	mux.HandleFunc("GET /version", func(w http.ResponseWriter, _ *http.Request) {
		stamp(w)
		w.Header().Set("Content-Type", "application/json")
		info := build
		if o.Details != nil {
			info.Details = o.Details()
		}
		_ = json.NewEncoder(w).Encode(info)
	})
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, r *http.Request) {
		stamp(w)
		if draining.Load() {
			http.Error(w, "shutting down", http.StatusServiceUnavailable)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		if failed := runChecks(ctx, o.Ready); len(failed) > 0 {
			http.Error(w, "not ready: "+strings.Join(failed, "; "), http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusOK)
	})

	// IAM writes its own changes to the trail, in the same transaction.
	var trail audittrail.Sink
	if sender := audittrail.FromEnv(); sender != nil && o.Name != "iam" {
		trail = sender
		ctx, stop := context.WithCancel(context.Background())
		sent := make(chan struct{})
		go func() {
			sender.Run(ctx)
			close(sent)
		}()
		defer func() {
			stop()
			<-sent
		}()
	} else if o.Name != "iam" && Production() {
		slog.Warn("AUDIT_URL is not set: changes are logged but do not reach the audit trail", "service", o.Name)
	}

	srv := &http.Server{
		Addr:              o.Addr,
		Handler:           middleware(o.Name, trail, mux),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       2 * time.Minute, // uploads are bounded by body limits; this bounds slow senders
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    64 << 10,
		ErrorLog:          slog.NewLogLogger(slog.Default().Handler(), slog.LevelWarn),
	}

	errCh := make(chan error, 2)
	go func() {
		slog.Info("listening", "service", o.Name, "addr", o.Addr, "release", build.Release, "commit", build.Commit)
		errCh <- srv.ListenAndServe()
	}()
	var tlsSrv *http.Server
	if o.TLSAddr != "" && o.TLS != nil {
		tlsSrv = &http.Server{
			Addr:              o.TLSAddr,
			Handler:           srv.Handler,
			TLSConfig:         o.TLS,
			ReadHeaderTimeout: srv.ReadHeaderTimeout,
			ReadTimeout:       srv.ReadTimeout,
			WriteTimeout:      srv.WriteTimeout,
			IdleTimeout:       srv.IdleTimeout,
			MaxHeaderBytes:    srv.MaxHeaderBytes,
			ErrorLog:          srv.ErrorLog,
		}
		go func() {
			slog.Info("listening with mutual TLS", "service", o.Name, "addr", o.TLSAddr)
			errCh <- tlsSrv.ListenAndServeTLS("", "") // certificates come from the TLS config
		}()
	}

	stop := o.Stop
	if stop == nil {
		var cancel context.CancelFunc
		stop, cancel = signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer cancel()
	}
	select {
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	case <-stop.Done():
	}

	draining.Store(true)
	slog.Info("shutting down", "service", o.Name, "drain_delay", o.DrainDelay, "timeout", o.ShutdownTimeout)
	if o.DrainDelay > 0 {
		time.Sleep(o.DrainDelay)
	}
	ctx, cancel := context.WithTimeout(context.Background(), o.ShutdownTimeout)
	defer cancel()
	if tlsSrv != nil {
		go tlsSrv.Shutdown(ctx)
	}
	return srv.Shutdown(ctx)
}

// DeviceTLSFromEnv returns the device mTLS listener settings from <PREFIX>_MTLS_ADDR, <PREFIX>_TLS_CERT,
// <PREFIX>_TLS_KEY and <PREFIX>_CLIENT_CA, or an empty address when <PREFIX>_MTLS_ADDR is not set.
func DeviceTLSFromEnv(prefix string) (string, *tls.Config, error) {
	addr := os.Getenv(prefix + "_MTLS_ADDR")
	if addr == "" {
		return "", nil, nil
	}
	cfg, err := devicetls.ServerConfig(os.Getenv(prefix+"_TLS_CERT"), os.Getenv(prefix+"_TLS_KEY"), os.Getenv(prefix+"_CLIENT_CA"))
	return addr, cfg, err
}

func runChecks(ctx context.Context, checks []Check) []string {
	var mu sync.Mutex
	var failed []string
	var wg sync.WaitGroup
	for _, c := range checks {
		wg.Add(1)
		go func(c Check) {
			defer wg.Done()
			if err := c.Func(ctx); err != nil {
				mu.Lock()
				failed = append(failed, c.Name+": "+err.Error())
				mu.Unlock()
			}
		}(c)
	}
	wg.Wait()
	return failed
}

type ctxKey int

const requestIDKey ctxKey = 0

// RequestID returns the request's ID, set by Middleware.
func RequestID(ctx context.Context) string {
	v, _ := ctx.Value(requestIDKey).(string)
	return v
}

// Middleware adds a request ID (taken from X-Request-Id when the caller sent a sane one), recovers panics as 500,
// and logs every request at debug level and every server error at error level.
func Middleware(service string, next http.Handler) http.Handler {
	return middleware(service, nil, next)
}

func middleware(service string, trail audittrail.Sink, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := r.Header.Get("X-Request-Id")
		if !validRequestID(id) {
			id = newRequestID()
		}
		w.Header().Set("X-Request-Id", id)
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		start := time.Now()
		defer func() {
			if p := recover(); p != nil {
				if p == http.ErrAbortHandler {
					panic(p)
				}
				slog.Error("panic in handler", "service", service, "request_id", id, "method", r.Method, "path", r.URL.Path,
					"panic", fmt.Sprint(p), "stack", string(debug.Stack()))
				if !rec.wrote {
					apierr.Write(rec, apierr.Internal, "internal error")
				}
				return
			}
			level := slog.LevelDebug
			if rec.status >= 500 {
				level = slog.LevelError
			}
			slog.Log(r.Context(), level, "request", "service", service, "request_id", id, "method", r.Method,
				"path", r.URL.Path, "status", rec.status, "duration_ms", time.Since(start).Milliseconds())
		}()
		if !decodeBody(rec, r) {
			return
		}
		req, done := audittrail.Watch(service, trail, r.WithContext(context.WithValue(r.Context(), requestIDKey, id)))
		var out http.ResponseWriter = rec
		if mux, ok := next.(*http.ServeMux); ok {
			if _, pattern := mux.Handler(req); pattern == "" {
				out = &unrouted{ResponseWriter: rec}
			}
		}
		next.ServeHTTP(out, req)
		done(rec.status, req.Pattern)
	})
}

// MaxDecodedBytes bounds a gzip request body once decompressed; each handler's own body limit, which now applies to
// the decompressed bytes, is usually far smaller.
const MaxDecodedBytes = 256 << 20

// decodeBody lets clients on slow links send gzip request bodies (Content-Encoding: gzip). It refuses other
// encodings and answers false when it has already written the response.
func decodeBody(w http.ResponseWriter, r *http.Request) bool {
	switch enc := strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Encoding"))); enc {
	case "", "identity":
		return true
	case "gzip":
		zr, err := gzip.NewReader(r.Body)
		if err != nil {
			apierr.Write(w, apierr.InvalidBody, "the body is not valid gzip")
			return false
		}
		r.Body = gzipBody{Reader: http.MaxBytesReader(w, io.NopCloser(zr), MaxDecodedBytes), zr: zr, raw: r.Body}
		r.Header.Del("Content-Encoding")
		r.Header.Del("Content-Length")
		r.ContentLength = -1
		return true
	default:
		apierr.Write(w, apierr.UnsupportedEncoding, "unsupported Content-Encoding "+enc+": send gzip or none")
		return false
	}
}

type gzipBody struct {
	io.Reader
	zr  *gzip.Reader
	raw io.ReadCloser
}

func (b gzipBody) Close() error {
	b.zr.Close()
	return b.raw.Close()
}

// unrouted turns the mux's own plain-text 404 and 405 into the shape of every other error.
type unrouted struct {
	http.ResponseWriter
	replaced bool
}

func (u *unrouted) WriteHeader(status int) {
	u.Header().Del("X-Content-Type-Options")
	switch status {
	case http.StatusNotFound:
		u.replaced = true
		apierr.Write(u.ResponseWriter, apierr.RouteNotFound, "no such address")
	case http.StatusMethodNotAllowed:
		u.replaced = true
		apierr.Write(u.ResponseWriter, apierr.MethodNotAllowed, "method not allowed: use "+u.Header().Get("Allow"))
	default:
		u.ResponseWriter.WriteHeader(status)
	}
}

func (u *unrouted) Write(b []byte) (int, error) {
	if u.replaced {
		return len(b), nil
	}
	return u.ResponseWriter.Write(b)
}

type statusRecorder struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (s *statusRecorder) WriteHeader(code int) {
	if !s.wrote {
		s.status, s.wrote = code, true
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	s.wrote = true
	return s.ResponseWriter.Write(b)
}

// Unwrap lets http.ResponseController reach the underlying writer (flush, deadlines).
func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func validRequestID(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for _, c := range id {
		if !(c == '-' || c == '_' || c == '.' || (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) {
			return false
		}
	}
	return true
}

func newRequestID() string {
	var b [12]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// SetupLogging installs the default logger from LOG_FORMAT and LOG_LEVEL.
func SetupLogging(service string) {
	var level slog.Level
	if err := level.UnmarshalText([]byte(Addr("LOG_LEVEL", "info"))); err != nil {
		level = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{Level: level}
	var h slog.Handler
	if strings.EqualFold(os.Getenv("LOG_FORMAT"), "json") {
		h = slog.NewJSONHandler(os.Stderr, opts)
	} else {
		h = slog.NewTextHandler(os.Stderr, opts)
	}
	slog.SetDefault(slog.New(h).With("service", service))
}

// Production reports whether KALDERA_ENV is "production".
func Production() bool { return strings.EqualFold(os.Getenv("KALDERA_ENV"), "production") }

// devMarkers are substrings of the credentials committed for local development (deploy/local/config).
var devMarkers = []string{"dev-", "-dev", "kaldera-dev", "iam-dev"}

// RefuseDevSecret returns an error in production when value looks like a committed development credential.
// Outside production it returns nil.
func RefuseDevSecret(what, value string) error {
	if !Production() {
		return nil
	}
	for _, m := range devMarkers {
		if strings.Contains(value, m) {
			return fmt.Errorf("%s looks like a development credential (contains %q); refusing to start with KALDERA_ENV=production", what, m)
		}
	}
	return nil
}

func envDuration(key string, def time.Duration) time.Duration {
	if v, err := time.ParseDuration(os.Getenv(key)); err == nil && v >= 0 {
		return v
	}
	return def
}
