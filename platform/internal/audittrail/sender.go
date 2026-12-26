package audittrail

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const (
	maxQueue = 20000
	// MaxBatch is the most entries one request carries.
	MaxBatch = 200
)

// Sender queues entries in memory and sends them to IAM, trying again while IAM is away. An entry it cannot keep is
// written to the log in full.
type Sender struct {
	URL       string
	TokenFile string
	HTTP      *http.Client
	Every     time.Duration

	mu    sync.Mutex
	queue []Entry
	wake  chan struct{}
}

// FromEnv is the sender AUDIT_URL asks for, or nil.
func FromEnv() *Sender {
	u := strings.TrimRight(os.Getenv("AUDIT_URL"), "/")
	if u == "" {
		return nil
	}
	return &Sender{URL: u, TokenFile: os.Getenv("AUDIT_TOKEN_FILE"), HTTP: &http.Client{Timeout: 10 * time.Second}, Every: 2 * time.Second, wake: make(chan struct{}, 1)}
}

func (s *Sender) Add(e Entry) {
	s.mu.Lock()
	full := len(s.queue) >= maxQueue
	if !full {
		s.queue = append(s.queue, e)
	}
	s.mu.Unlock()
	if full {
		lost("the queue is full", e)
		return
	}
	select {
	case s.wake <- struct{}{}:
	default:
	}
}

func lost(why string, entries ...Entry) {
	for _, e := range entries {
		b, _ := json.Marshal(e)
		slog.Error("audit: an entry did not reach the audit trail: "+why, "audit", true, "entry", string(b))
	}
}

// Run sends until ctx ends, then once more with what is left.
func (s *Sender) Run(ctx context.Context) {
	wait := s.Every
	failing := false
	for {
		select {
		case <-ctx.Done():
			last, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			if err := s.flush(last); err != nil {
				s.mu.Lock()
				lost(err.Error(), s.queue...)
				s.queue = nil
				s.mu.Unlock()
			}
			return
		case <-s.wake:
		case <-time.After(wait):
		}
		err := s.flush(ctx)
		switch {
		case err == nil:
			wait = s.Every
			if failing {
				slog.Info("audit: entries reach the audit trail again")
			}
			failing = false
		case ctx.Err() == nil:
			if !failing {
				slog.Warn("audit: entries wait in memory until IAM takes them", "err", err)
			}
			failing = true
			wait = min(2*wait, 30*time.Second)
			select {
			case <-ctx.Done():
			case <-time.After(wait):
			}
		}
	}
}

func (s *Sender) flush(ctx context.Context) error {
	for {
		s.mu.Lock()
		batch := append([]Entry(nil), s.queue[:min(len(s.queue), MaxBatch)]...)
		s.mu.Unlock()
		if len(batch) == 0 {
			return nil
		}
		refused, err := s.send(ctx, batch)
		if err != nil {
			return err
		}
		if refused != "" {
			lost(refused, batch...)
		}
		s.mu.Lock()
		s.queue = s.queue[len(batch):]
		s.mu.Unlock()
	}
}

// send returns why IAM will never take the batch, or an error when it may later.
func (s *Sender) send(ctx context.Context, batch []Entry) (string, error) {
	token, err := os.ReadFile(s.TokenFile)
	if err != nil {
		return "", fmt.Errorf("AUDIT_TOKEN_FILE: %w", err)
	}
	body, err := json.Marshal(map[string]any{"entries": batch})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.URL+"/v1/audit/entries", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	req.Header.Set("Content-Type", "application/json")
	res, err := s.HTTP.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(res.Body, 512))
	switch {
	case res.StatusCode < 300:
		return "", nil
	case res.StatusCode == http.StatusBadRequest || res.StatusCode == http.StatusRequestEntityTooLarge:
		return fmt.Sprintf("IAM refused it: %s", strings.TrimSpace(string(msg))), nil
	}
	return "", fmt.Errorf("IAM answered %d: %s", res.StatusCode, strings.TrimSpace(string(msg)))
}
