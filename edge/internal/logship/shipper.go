// Package logship sends a station's own log lines to the platform: always its warnings and errors, and every line
// at a chosen level while the desired state asks for full logs.
//
// Lines are redacted and rate-limited when they are written, kept in a durable buffer of their own (capped, oldest
// dropped first, so logs never take the data buffer's room), and uploaded in batches with backoff.
package logship

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/buffer"
)

const (
	MaxLineBytes = 8 << 10
	// Lines older than the platform accepts are dropped before they are sent; the margin covers clock skew.
	maxAge       = 7*24*time.Hour - time.Hour
	batchMax     = 500
	maxMemory    = 2000
	flushEvery   = time.Second
	summaryEvery = time.Minute
)

type Options struct {
	Dir     string // the buffer's directory
	Station string
	Token   string // the station's own token, never sent in a line
	// MaxBytes caps the buffer; default 4 MiB.
	MaxBytes int64
	// Rate and FullRate are lines per minute, normally and while full logs are asked for; Burst is the bucket size.
	// Defaults 60, 600 and 200.
	Rate, FullRate, Burst int
	// Push uploads a batch. An error that reports Permanent() true drops the batch; any other is retried.
	Push func(ctx context.Context, p wire.LogPush) error
	// Log reports the shipper's own trouble; it must not lead back into the shipper. Default: discarded.
	Log *slog.Logger
	Now func() time.Time
}

type Shipper struct {
	opt  Options
	red  redactor
	buf  *buffer.Log
	wake chan struct{}

	mu          sync.Mutex
	req         *wire.LogRequest
	tokens      float64
	filled      time.Time
	dropped     int
	droppedFrom time.Time
	summarised  time.Time
	pending     []wire.LogLine
}

func New(opt Options) (*Shipper, error) {
	if opt.MaxBytes <= 0 {
		opt.MaxBytes = 4 << 20
	}
	if opt.Rate <= 0 {
		opt.Rate = 60
	}
	if opt.FullRate <= 0 {
		opt.FullRate = 600
	}
	if opt.Burst <= 0 {
		opt.Burst = 200
	}
	if opt.Now == nil {
		opt.Now = time.Now
	}
	if opt.Log == nil {
		opt.Log = slog.New(slog.DiscardHandler)
	}
	if opt.Push == nil {
		return nil, errors.New("logship: Push is required")
	}
	buf, err := buffer.Open(filepath.Clean(opt.Dir), max(opt.MaxBytes/8, 64<<10))
	if err != nil {
		return nil, fmt.Errorf("logship: open buffer: %w", err)
	}
	return &Shipper{opt: opt, red: redactor{token: opt.Token}, buf: buf, wake: make(chan struct{}, 1),
		tokens: float64(opt.Burst), filled: opt.Now()}, nil
}

// SetRequest applies the desired state's full-logs request; nil asks for warnings and errors only. The request
// ends at its own time on the station's clock, whether or not the platform is reachable then.
func (s *Shipper) SetRequest(r *wire.LogRequest) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.req = r
}

// Full reports the level full logs are sent at and until when, or ok false when only warnings are sent.
func (s *Shipper) Full() (level string, until time.Time, ok bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.fullLocked(s.opt.Now())
}

func (s *Shipper) fullLocked(now time.Time) (string, time.Time, bool) {
	r := s.req
	if r == nil || !now.Before(r.Until) || (r.Level != Info && r.Level != Debug) {
		return "", time.Time{}, false
	}
	return r.Level, r.Until, true
}

func (s *Shipper) threshold(now time.Time) int {
	if level, _, ok := s.fullLocked(now); ok {
		return rank(level)
	}
	return rank(Warn)
}

// Wants reports whether a line at level would be sent now.
func (s *Shipper) Wants(level string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return rank(level) >= s.threshold(s.opt.Now())
}

// Program takes one line a supervised program wrote. A line without a level counts as a warning on stderr and as
// information on stdout.
func (s *Shipper) Program(name string, stderr bool, line []byte) {
	text := string(line)
	level, ok := lineLevel(text)
	if !ok {
		level = Info
		if stderr {
			level = Warn
		}
	}
	s.Add("program:"+name, level, text)
}

// Add takes one line: kept if its level is wanted now and the rate allows it, counted as dropped otherwise.
func (s *Shipper) Add(service, level, line string) {
	line = strings.TrimRight(line, "\r\n")
	if strings.TrimSpace(line) == "" {
		return
	}
	now := s.opt.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if rank(level) < s.threshold(now) {
		return
	}
	if !s.allowLocked(now) || len(s.pending) >= maxMemory {
		if s.dropped == 0 {
			s.droppedFrom = now
		}
		s.dropped++
		return
	}
	s.pending = append(s.pending, wire.LogLine{Time: now.UTC(), Service: service, Level: level, Line: clip(s.red.redact(line))})
}

func (s *Shipper) allowLocked(now time.Time) bool {
	rate := s.opt.Rate
	if _, _, ok := s.fullLocked(now); ok {
		rate = s.opt.FullRate
	}
	if d := now.Sub(s.filled); d > 0 {
		s.tokens = min(float64(s.opt.Burst), s.tokens+d.Minutes()*float64(rate))
	}
	s.filled = now
	if s.tokens < 1 {
		return false
	}
	s.tokens--
	return true
}

// clip keeps a line valid UTF-8 and within the platform's limit, cut at a character boundary.
func clip(line string) string {
	line = strings.ToValidUTF8(line, "�")
	if len(line) <= MaxLineBytes {
		return line
	}
	cut := MaxLineBytes
	for cut > 0 && !utf8.RuneStart(line[cut]) {
		cut--
	}
	return line[:cut]
}

// take returns the lines kept so far, with one more that counts the lines dropped since the last count, once a
// minute at most.
func (s *Shipper) take() []wire.LogLine {
	now := s.opt.Now()
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.pending
	s.pending = nil
	if s.dropped > 0 && now.Sub(s.summarised) >= summaryEvery {
		out = append(out, wire.LogLine{Time: now.UTC(), Service: "agent", Level: Warn,
			Line: fmt.Sprintf(`level=WARN msg="log lines dropped over the rate limit" dropped=%d since=%s`, s.dropped,
				s.droppedFrom.UTC().Format(time.RFC3339))})
		s.dropped = 0
		s.summarised = now
	}
	return out
}

// flush writes the kept lines to the buffer in one group, then drops the oldest lines over the cap.
func (s *Shipper) flush() error {
	lines := s.take()
	if len(lines) == 0 {
		return nil
	}
	payloads := make([][]byte, len(lines))
	for i, l := range lines {
		b, err := json.Marshal(l)
		if err != nil {
			return err
		}
		payloads[i] = b
	}
	if _, err := s.buf.Append(payloads...); err != nil {
		return err
	}
	if n, err := s.buf.DropOldest(s.opt.MaxBytes); err != nil {
		return err
	} else if n > 0 {
		s.opt.Log.Warn("log buffer full; oldest lines dropped", "bytes", n)
	}
	select {
	case s.wake <- struct{}{}:
	default:
	}
	return nil
}

// Run writes kept lines to the buffer every second and uploads them until ctx ends; lines still in memory then are
// written by Close.
func (s *Shipper) Run(ctx context.Context) {
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.upload(ctx)
	}()
	t := time.NewTicker(flushEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			<-done
			return
		case <-t.C:
			if err := s.flush(); err != nil {
				s.opt.Log.Warn("log buffer write failed", "err", err)
			}
		}
	}
}

// Close writes the lines still in memory, so the next start sends them, and closes the buffer.
func (s *Shipper) Close() error {
	err := s.flush()
	if cerr := s.buf.Close(); err == nil {
		err = cerr
	}
	return err
}

func (s *Shipper) upload(ctx context.Context) {
	wait := time.Duration(0)
	const base, ceiling = 500 * time.Millisecond, time.Minute
	for {
		if wait > 0 {
			select {
			case <-ctx.Done():
				return
			case <-time.After(wait + time.Duration(rand.Int63n(int64(wait)/4+1))):
			}
		}
		sent, err := s.sendOnce(ctx)
		switch {
		case ctx.Err() != nil:
			return
		case err != nil:
			wait = min(max(wait*2, base), ceiling)
			s.opt.Log.Warn("log upload failed; will retry", "err", err, "retry_in", wait)
		case sent:
			wait = 0
		default:
			wait = 0
			select {
			case <-ctx.Done():
				return
			case <-s.wake:
			case <-time.After(5 * time.Second):
			}
		}
	}
}

type permanent interface{ Permanent() bool }

// sendOnce uploads the oldest batch; sent is false when there was none.
func (s *Shipper) sendOnce(ctx context.Context) (sent bool, err error) {
	recs, err := s.buf.ReadFrom(s.buf.Cursor(), batchMax)
	if err != nil || len(recs) == 0 {
		return false, err
	}
	oldest := s.opt.Now().Add(-maxAge)
	push := wire.LogPush{StationID: s.opt.Station, Lines: make([]wire.LogLine, 0, len(recs))}
	for _, r := range recs {
		var l wire.LogLine
		if json.Unmarshal(r.Payload, &l) == nil && l.Time.After(oldest) {
			push.Lines = append(push.Lines, l)
		}
	}
	if len(push.Lines) > 0 {
		pctx, cancel := context.WithTimeout(ctx, 30*time.Second)
		err = s.opt.Push(pctx, push)
		cancel()
		var p permanent
		if errors.As(err, &p) && p.Permanent() {
			s.opt.Log.Warn("log batch refused; dropping it", "lines", len(push.Lines), "err", err)
			err = nil
		}
		if err != nil {
			return false, err
		}
	}
	// DropOldest may have moved the cursor past these records meanwhile; they were sent, so that is not a failure.
	if aerr := s.buf.Ack(recs[len(recs)-1].Next); aerr != nil && s.buf.Cursor().Less(recs[len(recs)-1].Next) {
		return true, aerr
	}
	return true, nil
}
