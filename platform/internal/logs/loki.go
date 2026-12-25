package logs

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const maxLokiBody = 32 << 20

// Loki is a client of Loki's query and push APIs.
type Loki struct {
	URL string
	// Tenant, when set, is sent as X-Scope-OrgID.
	Tenant string
	HTTP   *http.Client
}

type stream struct {
	Stream map[string]string `json:"stream"`
	Values [][2]string       `json:"values"`
}

type sample struct {
	Metric map[string]string `json:"metric"`
	Values [][2]any          `json:"values"`
}

func (l *Loki) Ready(ctx context.Context) error {
	_, err := l.get(ctx, "/ready", nil)
	return err
}

func (l *Loki) labelValues(ctx context.Context, label, selector string, start, end time.Time) ([]string, error) {
	var out []string
	q := url.Values{"start": {nanos(start)}, "end": {nanos(end)}}
	if selector != "" {
		q.Set("query", selector)
	}
	err := l.data(ctx, "/loki/api/v1/label/"+url.PathEscape(label)+"/values", q, &out)
	return out, err
}

func (l *Loki) streams(ctx context.Context, query string, start, end time.Time, limit int, direction string) ([]stream, error) {
	var d struct {
		ResultType string   `json:"resultType"`
		Result     []stream `json:"result"`
	}
	err := l.data(ctx, "/loki/api/v1/query_range", url.Values{
		"query": {query}, "start": {nanos(start)}, "end": {nanos(end)},
		"limit": {strconv.Itoa(limit)}, "direction": {direction},
	}, &d)
	if err == nil && d.ResultType != "streams" && len(d.Result) > 0 {
		err = fmt.Errorf("loki: result type %q, want streams", d.ResultType)
	}
	return d.Result, err
}

func (l *Loki) matrix(ctx context.Context, query string, start, end time.Time, step time.Duration) ([]sample, error) {
	var d struct {
		ResultType string   `json:"resultType"`
		Result     []sample `json:"result"`
	}
	err := l.data(ctx, "/loki/api/v1/query_range", url.Values{
		"query": {query}, "start": {nanos(start)}, "end": {nanos(end)},
		"step": {strconv.FormatInt(int64(step/time.Second), 10)},
	}, &d)
	if err == nil && d.ResultType != "matrix" && len(d.Result) > 0 {
		err = fmt.Errorf("loki: result type %q, want matrix", d.ResultType)
	}
	return d.Result, err
}

func (l *Loki) data(ctx context.Context, path string, q url.Values, into any) error {
	b, err := l.get(ctx, path, q)
	if err != nil {
		return err
	}
	var env struct {
		Status string          `json:"status"`
		Data   json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(b, &env); err != nil {
		return fmt.Errorf("loki: %w", err)
	}
	if env.Status != "success" {
		return fmt.Errorf("loki: status %q", env.Status)
	}
	if len(env.Data) == 0 || string(env.Data) == "null" {
		return nil
	}
	return json.Unmarshal(env.Data, into)
}

func (l *Loki) get(ctx context.Context, path string, q url.Values) ([]byte, error) {
	u := strings.TrimRight(l.URL, "/") + path
	if len(q) > 0 {
		u += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	if l.Tenant != "" {
		req.Header.Set("X-Scope-OrgID", l.Tenant)
	}
	resp, err := l.HTTP.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxLokiBody+1))
	if err != nil {
		return nil, err
	}
	if len(b) > maxLokiBody {
		return nil, errors.New("loki: response too large")
	}
	if resp.StatusCode != http.StatusOK {
		msg := strings.TrimSpace(string(b))
		if len(msg) > 300 {
			msg = msg[:300]
		}
		return nil, fmt.Errorf("loki: %s: %s", resp.Status, msg)
	}
	return b, nil
}

type pushStream struct {
	Stream map[string]string `json:"stream"`
	Values [][2]string       `json:"values"`
}

func (l *Loki) push(ctx context.Context, streams []pushStream) error {
	body, err := json.Marshal(map[string][]pushStream{"streams": streams})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(l.URL, "/")+"/loki/api/v1/push", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if l.Tenant != "" {
		req.Header.Set("X-Scope-OrgID", l.Tenant)
	}
	resp, err := l.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 300))
	if resp.StatusCode/100 != 2 {
		return fmt.Errorf("loki: push: %s: %s", resp.Status, strings.TrimSpace(string(b)))
	}
	return nil
}

func nanos(t time.Time) string { return strconv.FormatInt(t.UnixNano(), 10) }
