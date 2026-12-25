package authz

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
	"sync"
	"time"
)

// Client talks to OpenFGA over its HTTP API. It finds the store by name and, in it, the model whose content is the
// one compiled into this binary, so every replica of a service evaluates exactly the model it was built with. Until
// both exist (the bootstrap creates them), every call fails with ErrUnavailable.
type Client struct {
	URL       string
	StoreName string
	// Token is OpenFGA's pre-shared key, when it requires one.
	Token string
	Model *Model
	HTTP  *http.Client
	Now   func() time.Time

	mu      sync.Mutex
	storeID string
	modelID string
}

func NewClient(baseURL, storeName, token string) *Client {
	return &Client{URL: strings.TrimRight(baseURL, "/"), StoreName: storeName, Token: token, Model: DefaultModel,
		HTTP: &http.Client{Timeout: 5 * time.Second}, Now: time.Now}
}

type apiError struct {
	status  int
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (e *apiError) Error() string {
	return fmt.Sprintf("openfga %d %s: %s", e.status, e.Code, e.Message)
}

func (c *Client) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.URL+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.Token != "" {
		req.Header.Set("Authorization", "Bearer "+c.Token)
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	if resp.StatusCode/100 != 2 {
		e := &apiError{status: resp.StatusCode}
		_ = json.Unmarshal(b, e)
		if resp.StatusCode >= 500 || resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusTooManyRequests {
			return fmt.Errorf("%w: %w", ErrUnavailable, e)
		}
		return fmt.Errorf("%w: %w", ErrInvalid, e)
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(b, out)
}

func (c *Client) ids(ctx context.Context) (string, string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.modelID != "" {
		return c.storeID, c.modelID, nil
	}
	store, err := c.findStore(ctx)
	if err != nil {
		return "", "", err
	}
	if store == "" {
		return "", "", fmt.Errorf("%w: no store %q (run the authz bootstrap)", ErrUnavailable, c.StoreName)
	}
	model, err := c.findModel(ctx, store)
	if err != nil {
		return "", "", err
	}
	if model == "" {
		return "", "", fmt.Errorf("%w: store %q has no model %s (run the authz bootstrap)", ErrUnavailable, c.StoreName, c.Model.Hash()[:12])
	}
	c.storeID, c.modelID = store, model
	return store, model, nil
}

func (c *Client) findStore(ctx context.Context) (string, error) {
	token := ""
	for {
		var resp struct {
			Stores []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			} `json:"stores"`
			ContinuationToken string `json:"continuation_token"`
		}
		q := url.Values{"page_size": {"100"}, "name": {c.StoreName}}
		if token != "" {
			q.Set("continuation_token", token)
		}
		if err := c.do(ctx, http.MethodGet, "/stores?"+q.Encode(), nil, &resp); err != nil {
			return "", err
		}
		for _, s := range resp.Stores {
			if s.Name == c.StoreName {
				return s.ID, nil
			}
		}
		if resp.ContinuationToken == "" {
			return "", nil
		}
		token = resp.ContinuationToken
	}
}

func (c *Client) findModel(ctx context.Context, store string) (string, error) {
	token := ""
	for {
		var resp struct {
			Models            []json.RawMessage `json:"authorization_models"`
			ContinuationToken string            `json:"continuation_token"`
		}
		q := url.Values{"page_size": {"50"}}
		if token != "" {
			q.Set("continuation_token", token)
		}
		if err := c.do(ctx, http.MethodGet, "/stores/"+store+"/authorization-models?"+q.Encode(), nil, &resp); err != nil {
			return "", err
		}
		for _, raw := range resp.Models {
			var m struct {
				ID string `json:"id"`
			}
			if json.Unmarshal(raw, &m) != nil {
				continue
			}
			if h, err := contentHash(raw); err == nil && h == c.Model.Hash() {
				return m.ID, nil
			}
		}
		if resp.ContinuationToken == "" {
			return "", nil
		}
		token = resp.ContinuationToken
	}
}

// Bootstrap creates the store when it does not exist and writes the model when the store does not have it yet. It is
// safe to run any number of times, and from several processes (a duplicate model is harmless).
func (c *Client) Bootstrap(ctx context.Context) (storeID, modelID string, err error) {
	store, err := c.findStore(ctx)
	if err != nil {
		return "", "", err
	}
	if store == "" {
		var resp struct {
			ID string `json:"id"`
		}
		if err := c.do(ctx, http.MethodPost, "/stores", map[string]string{"name": c.StoreName}, &resp); err != nil {
			return "", "", err
		}
		store = resp.ID
	}
	model, err := c.findModel(ctx, store)
	if err != nil {
		return "", "", err
	}
	if model == "" {
		var resp struct {
			ID string `json:"authorization_model_id"`
		}
		if err := c.do(ctx, http.MethodPost, "/stores/"+store+"/authorization-models", json.RawMessage(c.Model.JSON()), &resp); err != nil {
			return "", "", err
		}
		model = resp.ID
	}
	c.mu.Lock()
	c.storeID, c.modelID = store, model
	c.mu.Unlock()
	return store, model, nil
}

type tupleKeyJSON struct {
	User      string         `json:"user"`
	Relation  string         `json:"relation"`
	Object    string         `json:"object"`
	Condition *conditionJSON `json:"condition,omitempty"`
}

type conditionJSON struct {
	Name    string         `json:"name"`
	Context map[string]any `json:"context,omitempty"`
}

func keyOf(t Tuple, withCondition bool) tupleKeyJSON {
	k := tupleKeyJSON{User: t.User, Relation: t.Relation, Object: t.Object}
	if withCondition && t.ValidUntil != nil {
		k.Condition = &conditionJSON{Name: "valid_until", Context: map[string]any{"valid_until": t.ValidUntil.UTC().Format(time.RFC3339Nano)}}
	}
	return k
}

func (c *Client) Ready(ctx context.Context) error {
	_, _, err := c.ids(ctx)
	return err
}

func (c *Client) Check(ctx context.Context, q Query) (bool, error) {
	store, model, err := c.ids(ctx)
	if err != nil {
		return false, err
	}
	var resp struct {
		Allowed bool `json:"allowed"`
	}
	err = c.do(ctx, http.MethodPost, "/stores/"+store+"/check", map[string]any{
		"authorization_model_id": model,
		"tuple_key":              tupleKeyJSON{User: q.User, Relation: q.Relation, Object: q.Object},
		"context":                conditionContext(c.Now()),
	}, &resp)
	return resp.Allowed, err
}

// maxBatch is OpenFGA's default limit of checks in one batch.
const maxBatch = 50

func (c *Client) BatchCheck(ctx context.Context, qs []Query) ([]bool, error) {
	store, model, err := c.ids(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]bool, len(qs))
	cc := conditionContext(c.Now())
	for start := 0; start < len(qs); start += maxBatch {
		end := min(start+maxBatch, len(qs))
		checks := make([]map[string]any, 0, end-start)
		for i := start; i < end; i++ {
			checks = append(checks, map[string]any{
				"tuple_key":      tupleKeyJSON{User: qs[i].User, Relation: qs[i].Relation, Object: qs[i].Object},
				"context":        cc,
				"correlation_id": strconv.Itoa(i),
			})
		}
		var resp struct {
			Result map[string]struct {
				Allowed bool `json:"allowed"`
				Error   *struct {
					Message string `json:"message"`
				} `json:"error"`
			} `json:"result"`
		}
		if err := c.do(ctx, http.MethodPost, "/stores/"+store+"/batch-check",
			map[string]any{"authorization_model_id": model, "checks": checks}, &resp); err != nil {
			return nil, err
		}
		for id, r := range resp.Result {
			i, err := strconv.Atoi(id)
			if err != nil || i < start || i >= end {
				continue
			}
			if r.Error != nil {
				return nil, fmt.Errorf("%w: %s", ErrInvalid, r.Error.Message)
			}
			out[i] = r.Allowed
		}
	}
	return out, nil
}

func (c *Client) ListObjects(ctx context.Context, user, relation, typ string) ([]string, error) {
	store, model, err := c.ids(ctx)
	if err != nil {
		return nil, err
	}
	var resp struct {
		Objects []string `json:"objects"`
	}
	err = c.do(ctx, http.MethodPost, "/stores/"+store+"/list-objects", map[string]any{
		"authorization_model_id": model, "type": typ, "relation": relation, "user": user, "context": conditionContext(c.Now()),
	}, &resp)
	if resp.Objects == nil {
		resp.Objects = []string{}
	}
	return resp.Objects, err
}

func (c *Client) Read(ctx context.Context, f Filter) ([]Tuple, error) {
	store, _, err := c.ids(ctx)
	if err != nil {
		return nil, err
	}
	out := []Tuple{}
	token := ""
	for {
		body := map[string]any{"page_size": 100}
		if f != (Filter{}) {
			body["tuple_key"] = map[string]string{"user": f.User, "relation": f.Relation, "object": f.Object}
		}
		if token != "" {
			body["continuation_token"] = token
		}
		var resp struct {
			Tuples []struct {
				Key tupleKeyJSON `json:"key"`
			} `json:"tuples"`
			ContinuationToken string `json:"continuation_token"`
		}
		if err := c.do(ctx, http.MethodPost, "/stores/"+store+"/read", body, &resp); err != nil {
			return nil, err
		}
		for _, t := range resp.Tuples {
			tu := Tuple{User: t.Key.User, Relation: t.Key.Relation, Object: t.Key.Object}
			if t.Key.Condition != nil && t.Key.Condition.Name == "valid_until" {
				if s, ok := t.Key.Condition.Context["valid_until"].(string); ok {
					if v, err := time.Parse(time.RFC3339Nano, s); err == nil {
						tu.ValidUntil = &v
					}
				}
			}
			out = append(out, tu)
		}
		if resp.ContinuationToken == "" {
			return out, nil
		}
		token = resp.ContinuationToken
	}
}

func (c *Client) Write(ctx context.Context, writes, deletes []Tuple) error {
	if len(writes)+len(deletes) > maxWrites {
		return fmt.Errorf("%w: at most %d tuples in one write", ErrInvalid, maxWrites)
	}
	err := c.write(ctx, writes, deletes)
	var e *apiError
	if errors.As(err, &e) && strings.Contains(e.Message, "different condition") {
		// A tuple exists with another expiry: OpenFGA cannot replace it in one request.
		if err := c.write(ctx, nil, append(append([]Tuple{}, deletes...), writes...)); err != nil {
			return err
		}
		return c.write(ctx, writes, nil)
	}
	return err
}

func (c *Client) write(ctx context.Context, writes, deletes []Tuple) error {
	if len(writes)+len(deletes) == 0 {
		return nil
	}
	store, model, err := c.ids(ctx)
	if err != nil {
		return err
	}
	body := map[string]any{"authorization_model_id": model}
	if len(writes) > 0 {
		keys := make([]tupleKeyJSON, len(writes))
		for i, t := range writes {
			keys[i] = keyOf(t, true)
		}
		body["writes"] = map[string]any{"tuple_keys": keys, "on_duplicate": "ignore"}
	}
	if len(deletes) > 0 {
		keys := make([]tupleKeyJSON, len(deletes))
		for i, t := range deletes {
			keys[i] = keyOf(t, false)
		}
		body["deletes"] = map[string]any{"tuple_keys": keys, "on_missing": "ignore"}
	}
	return c.do(ctx, http.MethodPost, "/stores/"+store+"/write", body, nil)
}

func (c *Client) DeleteStore(ctx context.Context) error {
	store, _, err := c.ids(ctx)
	if err != nil {
		return err
	}
	return c.do(ctx, http.MethodDelete, "/stores/"+store, nil, nil)
}
