// Package uplink is the station's client for the cloud front door.
//
// A batch counts as delivered only when the cloud responds 200. Any other outcome means the
// records stay in the local buffer and are sent again. The cloud deduplicates, so resending is safe.
//
// Authentication uses a bearer token over HTTPS for now. Device certificates (mTLS) replace this
// later.
package uplink

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Client talks to the ingest, device and logs services for one station.
type Client struct {
	IngestURL string
	DeviceURL string
	LogsURL   string
	AccessURL string
	StationID string
	Token     string
	HTTP      *http.Client
	// Plain turns request compression off, for a platform that does not yet accept gzip bodies.
	Plain bool
}

// gzipFrom is the body size from which JSON requests are sent gzip-compressed: smaller ones gain nothing.
const gzipFrom = 512

// newRequest builds a request carrying body as JSON, gzip-compressed when that is worth it.
func (c *Client) newRequest(ctx context.Context, method, url string, body []byte) (*http.Request, error) {
	var rdr io.Reader
	gzipped := false
	if body != nil {
		rdr = bytes.NewReader(body)
		if !c.Plain && len(body) >= gzipFrom {
			var buf bytes.Buffer
			zw := gzip.NewWriter(&buf)
			if _, err := zw.Write(body); err != nil {
				return nil, err
			}
			if err := zw.Close(); err != nil {
				return nil, err
			}
			rdr, gzipped = &buf, true
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, url, rdr)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if gzipped {
		req.Header.Set("Content-Encoding", "gzip")
	}
	return req, nil
}

// New returns a client with a timeout on every request.
func New(ingestURL, deviceURL, stationID, token string) *Client {
	return &Client{
		IngestURL: strings.TrimRight(ingestURL, "/"),
		DeviceURL: strings.TrimRight(deviceURL, "/"),
		StationID: stationID,
		Token:     token,
		HTTP:      &http.Client{Timeout: 15 * time.Second},
		Plain:     os.Getenv("AGENT_UPLINK_GZIP") == "off",
	}
}

// SendBatch uploads one batch and returns the cloud's result.
func (c *Client) SendBatch(ctx context.Context, b wire.Batch) (wire.BatchResult, error) {
	var res wire.BatchResult
	err := c.postJSON(ctx, c.IngestURL+"/v1/batches", b, &res)
	return res, err
}

// Heartbeat reports link state and backlog. The answer is empty from a device service that predates it.
func (c *Client) Heartbeat(ctx context.Context, hb wire.Heartbeat) (wire.HeartbeatResponse, error) {
	var res wire.HeartbeatResponse
	path := fmt.Sprintf("%s/v1/stations/%s/heartbeat", c.DeviceURL, c.StationID)
	err := c.postJSON(ctx, path, hb, &res)
	return res, err
}

// PushLogs sends a batch of the station's log lines; a refusal is a *StatusError.
func (c *Client) PushLogs(ctx context.Context, p wire.LogPush) error {
	body, err := json.Marshal(p)
	if err != nil {
		return err
	}
	req, err := c.newRequest(ctx, http.MethodPost, strings.TrimRight(c.LogsURL, "/")+"/v1/logs/push", body)
	if err != nil {
		return err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("uplink: log push: %w", err)
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode/100 != 2 {
		return &StatusError{Op: "log push", Code: resp.StatusCode, Message: strings.TrimSpace(string(msg))}
	}
	return nil
}

// DesiredState fetches the configuration the cloud wants this station to run.
func (c *Client) DesiredState(ctx context.Context) (wire.DesiredState, error) {
	var ds wire.DesiredState
	path := fmt.Sprintf("%s/v1/stations/%s/desired-state", c.DeviceURL, c.StationID)
	err := c.do(ctx, http.MethodGet, path, nil, &ds)
	return ds, err
}

// JoinRemoteAccess asks the access service for a remote access session's one-time join key.
func (c *Client) JoinRemoteAccess(ctx context.Context, sessionID string) (wire.RemoteAccessJoin, error) {
	var res wire.RemoteAccessJoin
	path := fmt.Sprintf("%s/v1/access/station-sessions/%s/join", strings.TrimRight(c.AccessURL, "/"), url.PathEscape(sessionID))
	err := c.do(ctx, http.MethodPost, path, []byte("{}"), &res)
	return res, err
}

func (c *Client) postJSON(ctx context.Context, url string, in, out any) error {
	body, err := json.Marshal(in)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodPost, url, body, out)
}

func (c *Client) do(ctx context.Context, method, url string, body []byte, out any) error {
	req, err := c.newRequest(ctx, method, url, body)
	if err != nil {
		return err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("uplink: %s %s: %w", method, url, err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("uplink: %s %s: status %d: %s", method, url, resp.StatusCode, strings.TrimSpace(string(data)))
	}
	if out != nil && len(data) > 0 {
		if err := json.Unmarshal(data, out); err != nil {
			return fmt.Errorf("uplink: decode response: %w", err)
		}
	}
	return nil
}

// UploadSegment sends one segment file and returns nil only when the platform stored it. The
// request may take long on a slow link, so it has its own timeout rather than the client's.
func (c *Client) UploadSegment(ctx context.Context, sid string, start, end time.Time, sha, contentType string, body io.Reader, size int64) error {
	return c.UploadSegmentWithin(ctx, 30*time.Minute, sid, start, end, sha, contentType, body, size)
}

// UploadSegmentWithin is UploadSegment with its own timeout, for a large file sent at a capped rate.
func (c *Client) UploadSegmentWithin(ctx context.Context, timeout time.Duration, sid string, start, end time.Time, sha, contentType string, body io.Reader, size int64) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.IngestURL+"/v1/segments:upload", body)
	if err != nil {
		return err
	}
	req.ContentLength = size
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("X-Producer-Id", c.StationID)
	req.Header.Set("X-Segment-Sid", sid)
	req.Header.Set("X-Segment-Start", start.UTC().Format(time.RFC3339Nano))
	req.Header.Set("X-Segment-End", end.UTC().Format(time.RFC3339Nano))
	req.Header.Set("X-Content-SHA256", sha)
	client := *c.HTTP
	client.Timeout = 0 // bounded by ctx
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("uplink: segment upload: %w", err)
	}
	defer resp.Body.Close()
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode != http.StatusOK {
		return &StatusError{Op: "segment upload", Code: resp.StatusCode, Message: strings.TrimSpace(string(msg))}
	}
	return nil
}

// StatusError is a refusal by the platform. Permanent ones (a bad file, an unknown stream) will be refused again.
type StatusError struct {
	Op      string
	Code    int
	Message string
}

func (e *StatusError) Error() string {
	return fmt.Sprintf("uplink: %s: status %d: %s", e.Op, e.Code, e.Message)
}

func (e *StatusError) Permanent() bool {
	return e.Code >= 400 && e.Code < 500 && e.Code != http.StatusRequestTimeout && e.Code != http.StatusTooManyRequests &&
		e.Code != http.StatusUnauthorized && e.Code != http.StatusForbidden
}
