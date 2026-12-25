package sdk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"time"
)

// DefaultSocket is where the agent listens unless KALDERA_AGENT_SOCKET says otherwise.
const DefaultSocket = "/run/kaldera/agent.sock"

const SocketEnv = "KALDERA_AGENT_SOCKET"

// The host is ignored: every request goes to the socket.
const base = "http://agent"

type Client struct {
	http *http.Client
}

// Dial returns a client for the agent's socket; an empty path uses KALDERA_AGENT_SOCKET, then DefaultSocket.
// Nothing connects until the first call, so a program can start before the agent.
func Dial(path string) *Client {
	if path == "" {
		path = os.Getenv(SocketEnv)
	}
	if path == "" {
		path = DefaultSocket
	}
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", path)
		},
		MaxIdleConns: 4,
	}
	return &Client{http: &http.Client{Transport: tr, Timeout: 30 * time.Second}}
}

func (c *Client) Station(ctx context.Context) (Station, error) {
	var s Station
	err := c.do(ctx, http.MethodGet, "/v1/station", nil, "", &s)
	return s, err
}

// Observe returns only after the agent has written every reading to its durable buffer. A batch is all or nothing:
// one unknown channel refuses the whole batch.
func (c *Client) Observe(ctx context.Context, obs ...Observation) error {
	if len(obs) == 0 {
		return nil
	}
	b, err := json.Marshal(ObserveRequest{Observations: obs})
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, "/v1/observations", bytes.NewReader(b), "application/json", nil)
}

// PutSegment returns once the agent holds the file; it is uploaded later and kept until the platform has it.
func (c *Client) PutSegment(ctx context.Context, s Segment, body io.Reader) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v1/segments", body)
	if err != nil {
		return err
	}
	req.Header.Set("X-Segment-Sid", s.SID)
	req.Header.Set("X-Segment-Start", s.Start.UTC().Format(time.RFC3339Nano))
	req.Header.Set("X-Segment-End", s.End.UTC().Format(time.RFC3339Nano))
	ct := s.ContentType
	if ct == "" {
		ct = "application/octet-stream"
	}
	req.Header.Set("Content-Type", ct)
	return c.send(req, nil)
}

func (c *Client) ReportHealth(ctx context.Context, h Health) error {
	b, err := json.Marshal(h)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, "/v1/health", bytes.NewReader(b), "application/json", nil)
}

func (c *Client) do(ctx context.Context, method, path string, body io.Reader, ct string, out any) error {
	req, err := http.NewRequestWithContext(ctx, method, base+path, body)
	if err != nil {
		return err
	}
	if ct != "" {
		req.Header.Set("Content-Type", ct)
	}
	return c.send(req, out)
}

func (c *Client) send(req *http.Request, out any) error {
	resp, err := c.http.Do(req)
	if err != nil {
		return &Error{Status: 0, Message: err.Error(), Retryable: true}
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		e := &Error{Status: resp.StatusCode, Retryable: resp.StatusCode >= 500 || resp.StatusCode == http.StatusTooManyRequests}
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		if json.Unmarshal(b, e) != nil || e.Message == "" {
			e.Message = string(bytes.TrimSpace(b))
		}
		e.Status = resp.StatusCode
		return e
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

// Retryable reports whether an error from the client is worth retrying (the agent is restarting, or busy).
func Retryable(err error) bool {
	var e *Error
	return errors.As(err, &e) && e.Retryable
}
