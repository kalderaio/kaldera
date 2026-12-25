package backup

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"sort"
	"strings"
	"time"
)

// OpenBao takes Raft snapshots. A snapshot is encrypted: restoring needs the unseal keys of the store it came from.
type OpenBao struct {
	URL    string // the active node
	Token  string // or, when empty, log in with Role and JWT
	Role   string
	JWT    string
	HTTP   *http.Client
	Store  Store
	Prefix string // for example openbao/
	Keep   time.Duration
	Now    func() time.Time
}

func (b *OpenBao) Run(ctx context.Context) (key string, size int64, deleted int, err error) {
	now := time.Now
	if b.Now != nil {
		now = b.Now
	}
	at := now().UTC()
	token := b.Token
	if token == "" {
		if token, err = b.login(ctx); err != nil {
			return "", 0, 0, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(b.URL, "/")+"/v1/sys/storage/raft/snapshot", nil)
	if err != nil {
		return "", 0, 0, err
	}
	req.Header.Set("X-Vault-Token", token)
	resp, err := b.HTTP.Do(req)
	if err != nil {
		return "", 0, 0, fmt.Errorf("backup: OpenBao snapshot: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", 0, 0, fmt.Errorf("backup: OpenBao snapshot: %s", refusal(resp))
	}
	// Via a file, so a cut-off snapshot is never stored.
	f, err := os.CreateTemp("", "openbao-*.snap")
	if err != nil {
		return "", 0, 0, err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	if size, err = io.Copy(f, resp.Body); err != nil {
		return "", 0, 0, fmt.Errorf("backup: OpenBao snapshot: %w", err)
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return "", 0, 0, err
	}
	if err = CheckSnapshot(f); err != nil {
		return "", 0, 0, err
	}
	if _, err = f.Seek(0, io.SeekStart); err != nil {
		return "", 0, 0, err
	}
	key = b.Prefix + at.Format(stamp) + ".snap"
	if err = b.Store.PutReader(ctx, key, f, size, octetStream); err != nil {
		return "", 0, 0, fmt.Errorf("backup: store the OpenBao snapshot: %w", err)
	}
	keys, err := b.List(ctx)
	if err != nil {
		return key, size, 0, err
	}
	for _, k := range keys {
		t, perr := time.Parse(stamp, strings.TrimSuffix(strings.TrimPrefix(k, b.Prefix), ".snap"))
		if perr != nil || k == key || at.Sub(t) <= b.Keep {
			continue
		}
		if err = b.Store.Delete(ctx, k); err != nil {
			return key, size, deleted, fmt.Errorf("backup: delete %s: %w", k, err)
		}
		deleted++
	}
	return key, size, deleted, nil
}

func (b *OpenBao) List(ctx context.Context) ([]string, error) {
	objs, err := b.Store.List(ctx, b.Prefix)
	if err != nil {
		return nil, fmt.Errorf("backup: list OpenBao snapshots: %w", err)
	}
	var out []string
	for _, o := range objs {
		if strings.HasSuffix(o.Key, ".snap") {
			out = append(out, o.Key)
		}
	}
	sort.Strings(out)
	return out, nil
}

func (b *OpenBao) login(ctx context.Context) (string, error) {
	body, _ := json.Marshal(map[string]string{"role": b.Role, "jwt": b.JWT})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(b.URL, "/")+"/v1/auth/kubernetes/login", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	resp, err := b.HTTP.Do(req)
	if err != nil {
		return "", fmt.Errorf("backup: OpenBao login: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("backup: OpenBao login as %s: %s", b.Role, refusal(resp))
	}
	var r struct {
		Auth struct {
			Token string `json:"client_token"`
		} `json:"auth"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&r); err != nil {
		return "", fmt.Errorf("backup: OpenBao login: %w", err)
	}
	if r.Auth.Token == "" {
		return "", errors.New("backup: OpenBao login gave no token")
	}
	return r.Auth.Token, nil
}

func refusal(resp *http.Response) string {
	msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
	return resp.Status + ": " + strings.TrimSpace(string(msg))
}

// CheckSnapshot refuses a cut-off snapshot, whose checksums, written last, are missing.
func CheckSnapshot(r io.Reader) error {
	z, err := gzip.NewReader(r)
	if err != nil {
		return fmt.Errorf("backup: not an OpenBao snapshot: %w", err)
	}
	t, whole := tar.NewReader(z), false
	for {
		h, err := t.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("backup: incomplete OpenBao snapshot: %w", err)
		}
		if _, err := io.Copy(io.Discard, t); err != nil {
			return fmt.Errorf("backup: incomplete OpenBao snapshot: %w", err)
		}
		whole = whole || strings.HasPrefix(h.Name, "SHA256SUMS")
	}
	if _, err := io.Copy(io.Discard, z); err != nil {
		return fmt.Errorf("backup: incomplete OpenBao snapshot: %w", err)
	}
	if !whole {
		return errors.New("backup: incomplete OpenBao snapshot: no checksums")
	}
	return nil
}
