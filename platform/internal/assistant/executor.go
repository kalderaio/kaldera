package assistant

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"
)

// Executor runs a tool call the model asked for, with the person's delegated token.
type Executor interface {
	Execute(ctx context.Context, token string, call Call) Result
}

// Call is one tool call, already checked against the turn's offered tools and their input schema.
type Call struct {
	ID    string
	Tool  ToolDef
	Input json.RawMessage
}

// Result is what a call gave. Content goes to the model; Data, the full result, is kept for blocks under the
// conversation's retention.
type Result struct {
	OK      bool
	Content string
	Data    json.RawMessage
	Route   string
	Status  int
}

// NoTools answers every call as not available: the tool layer is not part of this build yet.
type NoTools struct{}

func (NoTools) Execute(context.Context, string, Call) Result {
	return Result{Content: `{"error":"this tool is not available yet"}`}
}

// Delegator trades the person's token exchanged for the assistant app for a short delegated token.
type Delegator interface {
	Delegate(ctx context.Context, subjectToken string, ttl time.Duration) (Delegation, error)
}

type Delegation struct {
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
}

// DelegationError is IAM's refusal, with its code.
type DelegationError struct {
	Status int
	Code   string
}

func (e *DelegationError) Error() string {
	return fmt.Sprintf("iam refused delegation: %d %s", e.Status, e.Code)
}

// IAMDelegator calls IAM's POST /v1/tokens:delegate with the service's own token, read from TokenFile on every call
// when set.
type IAMDelegator struct {
	URL       string
	Token     string
	TokenFile string
	HTTP      *http.Client
}

func (d *IAMDelegator) serviceToken() (string, error) {
	if d.TokenFile == "" {
		if d.Token == "" {
			return "", errors.New("the assistant has no service token")
		}
		return d.Token, nil
	}
	raw, err := os.ReadFile(d.TokenFile)
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(raw)), nil
}

func (d *IAMDelegator) Delegate(ctx context.Context, subjectToken string, ttl time.Duration) (Delegation, error) {
	tok, err := d.serviceToken()
	if err != nil {
		return Delegation{}, err
	}
	body, _ := json.Marshal(map[string]any{"subject_token": subjectToken, "ttl_seconds": int(ttl / time.Second)})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(d.URL, "/")+"/v1/tokens:delegate", bytes.NewReader(body))
	if err != nil {
		return Delegation{}, err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "application/json")
	c := d.HTTP
	if c == nil {
		c = &http.Client{Timeout: 10 * time.Second}
	}
	res, err := c.Do(req)
	if err != nil {
		return Delegation{}, err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if res.StatusCode != http.StatusOK {
		var e struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(raw, &e)
		return Delegation{}, &DelegationError{Status: res.StatusCode, Code: e.Code}
	}
	var out Delegation
	if err := json.Unmarshal(raw, &out); err != nil || out.Token == "" {
		return Delegation{}, errors.New("iam: the delegation answer has no token")
	}
	return out, nil
}

// checkInput holds a call's input to its tool's schema at the top level: an object with the required properties,
// no other ones, and values of the declared type and enum.
func checkInput(schema, input json.RawMessage) error {
	var in map[string]any
	if len(bytes.TrimSpace(input)) == 0 {
		input = []byte("{}")
	}
	if err := json.Unmarshal(input, &in); err != nil || in == nil {
		return errors.New("the input must be a JSON object")
	}
	var s struct {
		Properties map[string]struct {
			Type any   `json:"type"`
			Enum []any `json:"enum"`
		} `json:"properties"`
		Required []string `json:"required"`
	}
	if err := json.Unmarshal(schema, &s); err != nil {
		return errors.New("the tool has no usable schema")
	}
	for _, r := range s.Required {
		if _, ok := in[r]; !ok {
			return fmt.Errorf("%s is required", r)
		}
	}
	for k, v := range in {
		p, ok := s.Properties[k]
		if !ok {
			return fmt.Errorf("%s is not a parameter of this tool", k)
		}
		if p.Type != nil && !typeFits(p.Type, v) {
			return fmt.Errorf("%s has the wrong type", k)
		}
		if len(p.Enum) > 0 && !slices.ContainsFunc(p.Enum, func(e any) bool { return fmt.Sprint(e) == fmt.Sprint(v) }) {
			return fmt.Errorf("%s is not one of the allowed values", k)
		}
	}
	return nil
}

func typeFits(t any, v any) bool {
	var types []string
	switch x := t.(type) {
	case string:
		types = []string{x}
	case []any:
		for _, y := range x {
			if s, ok := y.(string); ok {
				types = append(types, s)
			}
		}
	}
	for _, name := range types {
		switch val := v.(type) {
		case nil:
			if name == "null" {
				return true
			}
		case string:
			if name == "string" {
				return true
			}
		case bool:
			if name == "boolean" {
				return true
			}
		case float64:
			if name == "number" || (name == "integer" && val == float64(int64(val))) {
				return true
			}
		case []any:
			if name == "array" {
				return true
			}
		case map[string]any:
			if name == "object" {
				return true
			}
		}
	}
	return len(types) == 0
}
