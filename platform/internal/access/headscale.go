package access

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// StationTag is the tag every station node carries on the private network.
const StationTag = "tag:station"

// Headscale mints join keys and removes nodes through Headscale's REST API (/api/v1), with an API key.
type Headscale struct {
	URL    string // e.g. https://headscale.headscale.svc:8443
	APIKey string
	// LoginServer is the address stations join at; default URL.
	LoginServer string
	HTTP        *http.Client
}

type hsError struct {
	status int
	msg    string
}

func (e *hsError) Error() string { return fmt.Sprintf("headscale: status %d: %s", e.status, e.msg) }

func (h *Headscale) do(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		b, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(h.URL, "/")+"/api/v1/"+path, body)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+h.APIKey)
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := h.HTTP.Do(req)
	if err != nil {
		return fmt.Errorf("headscale: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return fmt.Errorf("headscale: %w", err)
	}
	if resp.StatusCode/100 != 2 {
		var e struct {
			Message string `json:"message"`
		}
		if json.Unmarshal(raw, &e) != nil || e.Message == "" {
			e.Message = strings.TrimSpace(string(raw))
		}
		return &hsError{status: resp.StatusCode, msg: truncateRunes(e.Message, 300)}
	}
	if out == nil {
		return nil
	}
	return json.Unmarshal(raw, out)
}

func (h *Headscale) loginServer() string {
	if h.LoginServer != "" {
		return h.LoginServer
	}
	return h.URL
}

// JoinKey is a minted pre-auth key. ID is Headscale's and not secret; Key is.
type JoinKey struct {
	ID  string
	Key string
}

// CreateJoinKey mints a single-use key for an ephemeral node tagged tag:station, valid until until. A tagged key
// belongs to no user: the node is owned by its tag.
func (h *Headscale) CreateJoinKey(ctx context.Context, until time.Time) (JoinKey, error) {
	in := map[string]any{
		"reusable":   false,
		"ephemeral":  true,
		"expiration": until.UTC().Format(time.RFC3339),
		"aclTags":    []string{StationTag},
	}
	var out struct {
		PreAuthKey struct {
			ID        string   `json:"id"`
			Key       string   `json:"key"`
			Reusable  bool     `json:"reusable"`
			Ephemeral bool     `json:"ephemeral"`
			ACLTags   []string `json:"aclTags"`
		} `json:"preAuthKey"`
	}
	if err := h.do(ctx, http.MethodPost, "preauthkey", in, &out); err != nil {
		return JoinKey{}, err
	}
	k := out.PreAuthKey
	if k.Key == "" || k.ID == "" {
		return JoinKey{}, errors.New("headscale: no key in the answer")
	}
	if k.Reusable || !k.Ephemeral || len(k.ACLTags) != 1 || k.ACLTags[0] != StationTag {
		h.ExpireKey(ctx, k.ID)
		return JoinKey{}, errors.New("headscale: the key is not single-use, ephemeral and tagged tag:station; expired it")
	}
	return JoinKey{ID: k.ID, Key: k.Key}, nil
}

// ExpireKey makes a minted key unusable; it is best effort, as the key expires on its own.
func (h *Headscale) ExpireKey(ctx context.Context, id string) error {
	return h.do(ctx, http.MethodPost, "preauthkey/expire", map[string]string{"id": id}, nil)
}

type hsNode struct {
	ID         string `json:"id"`
	PreAuthKey *struct {
		ID string `json:"id"`
	} `json:"preAuthKey"`
}

// DeleteNodesJoinedWith removes the nodes that joined with any of the keys and returns how many it removed.
func (h *Headscale) DeleteNodesJoinedWith(ctx context.Context, keyIDs []string) (int, error) {
	if len(keyIDs) == 0 {
		return 0, nil
	}
	var out struct {
		Nodes []hsNode `json:"nodes"`
	}
	if err := h.do(ctx, http.MethodGet, "node", nil, &out); err != nil {
		return 0, err
	}
	keys := map[string]bool{}
	for _, k := range keyIDs {
		keys[k] = true
	}
	n := 0
	for _, node := range out.Nodes {
		if node.PreAuthKey == nil || !keys[node.PreAuthKey.ID] {
			continue
		}
		err := h.do(ctx, http.MethodDelete, "node/"+url.PathEscape(node.ID), nil, nil)
		var he *hsError
		if errors.As(err, &he) && he.status == http.StatusNotFound {
			continue
		}
		if err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}

func truncateRunes(s string, n int) string {
	if r := []rune(s); len(r) > n {
		return string(r[:n])
	}
	return s
}
