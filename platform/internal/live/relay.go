package live

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Relay talks to MediaMTX's control API (v3).
type Relay struct {
	API      string // e.g. http://127.0.0.1:9997
	User     string
	Password string
	HTTP     *http.Client
}

type pathConf struct {
	Source         string `json:"source"`
	SourceOnDemand bool   `json:"sourceOnDemand"`
	RTSPTransport  string `json:"rtspTransport"`
}

func (r *Relay) do(ctx context.Context, method, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(r.API, "/")+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if r.User != "" {
		req.SetBasicAuth(r.User, r.Password)
	}
	client := r.HTTP
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("relay: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("relay: %s %s: %s %s", method, path, resp.Status, strings.TrimSpace(string(msg)))
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

// apiName escapes a path name, keeping its slashes.
func apiName(name string) string {
	parts := strings.Split(name, "/")
	for i, p := range parts {
		parts[i] = url.PathEscape(p)
	}
	return strings.Join(parts, "/")
}

// Sync leaves an unchanged path alone, so its viewers are not cut off. warm tells which feeds the relay keeps pulling
// while nobody watches; the others are pulled on demand.
func (r *Relay) Sync(ctx context.Context, feeds []Feed, warm map[string]bool, password func(Feed) (string, error)) error {
	var list struct {
		Items []struct {
			Name string `json:"name"`
			pathConf
		} `json:"items"`
	}
	if err := r.do(ctx, http.MethodGet, "/v3/config/paths/list?itemsPerPage=1000", nil, &list); err != nil {
		return err
	}
	have := map[string]pathConf{}
	for _, it := range list.Items {
		if strings.HasPrefix(it.Name, PathPrefix) {
			have[it.Name] = it.pathConf
		}
	}
	var errs []string
	put := func(name string, want pathConf) {
		cur, ok := have[name]
		delete(have, name)
		var err error
		switch {
		case !ok:
			err = r.do(ctx, http.MethodPost, "/v3/config/paths/add/"+apiName(name), want, nil)
		case cur != want:
			err = r.do(ctx, http.MethodPost, "/v3/config/paths/replace/"+apiName(name), want, nil)
		}
		if err != nil {
			errs = append(errs, err.Error())
		}
	}
	for _, f := range feeds {
		pw, err := password(f)
		if err != nil {
			errs = append(errs, f.ID+": "+err.Error())
			delete(have, f.Path())
			delete(have, f.Path()+SubSuffix)
			continue
		}
		onDemand := !warm[f.ID]
		put(f.Path(), pathConf{Source: f.Source(pw), SourceOnDemand: onDemand, RTSPTransport: transport(f.Transport)})
		if f.SubPath() != "" {
			put(f.SubPath(), pathConf{Source: f.SubSource(pw), SourceOnDemand: onDemand, RTSPTransport: transport(f.Transport)})
		}
	}
	for name := range have {
		if err := r.do(ctx, http.MethodDelete, "/v3/config/paths/delete/"+apiName(name), nil, nil); err != nil {
			errs = append(errs, err.Error())
		}
	}
	if len(errs) > 0 {
		return fmt.Errorf("relay sync: %s", strings.Join(errs, "; "))
	}
	return nil
}

func transport(t string) string {
	if t == "" {
		return "automatic"
	}
	return t
}

// PathState is one relay path as the relay's API reports it.
type PathState struct {
	Ready         bool       `json:"ready"`
	ReadyTime     *time.Time `json:"readyTime"`
	Readers       []any      `json:"readers"`
	BytesReceived uint64     `json:"bytesReceived"`
}

// Paths lists the relay's live paths by name; a path with no entry is idle.
func (r *Relay) Paths(ctx context.Context) (map[string]PathState, error) {
	var list struct {
		Items []struct {
			Name string `json:"name"`
			PathState
		} `json:"items"`
	}
	if err := r.do(ctx, http.MethodGet, "/v3/paths/list?itemsPerPage=1000", nil, &list); err != nil {
		return nil, err
	}
	out := map[string]PathState{}
	for _, it := range list.Items {
		if strings.HasPrefix(it.Name, PathPrefix) {
			out[it.Name] = it.PathState
		}
	}
	return out, nil
}
