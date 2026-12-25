// Package clickhouse is a minimal ClickHouse HTTP client. It uses only the standard library.
// Queries use server-side parameters ({name:Type}), so values are never spliced into SQL.
package clickhouse

import (
	"bytes"
	"context"
	"embed"
	"fmt"
	"github.com/openkaldera/kaldera/platform/internal/migrate"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

// Client talks to one ClickHouse HTTP endpoint.
type Client struct {
	URL      string
	User     string
	Password string
	HTTP     *http.Client
}

// New returns a client with a request timeout.
func New(rawURL, user, password string) *Client {
	return &Client{
		URL:      strings.TrimRight(rawURL, "/"),
		User:     user,
		Password: password,
		HTTP:     &http.Client{Timeout: 60 * time.Second},
	}
}

// Migrations returns the embedded ClickHouse migrations.
func Migrations() ([]migrate.Migration, error) {
	return migrate.Load(migrationFiles, "migrations")
}

// EnsureSchema applies pending migrations. Run it from one process at a time (see migrate.CH).
func (c *Client) EnsureSchema(ctx context.Context) error {
	ms, err := Migrations()
	if err != nil {
		return err
	}
	_, err = (&migrate.CH{DB: c}).Up(ctx, ms)
	return err
}

// CheckSchema returns an error when migrations are pending or an applied one changed.
func (c *Client) CheckSchema(ctx context.Context) error {
	ms, err := Migrations()
	if err != nil {
		return err
	}
	return (&migrate.CH{DB: c}).Check(ctx, ms)
}

// MigrateCommand runs "up", "status" or "check" for a command line (the migration Job); it returns the exit code.
func (c *Client) MigrateCommand(ctx context.Context, action string, out io.Writer) int {
	ms, err := Migrations()
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	return migrate.Command(ctx, &migrate.CH{DB: c}, ms, action, out)
}

// PrepareSchema applies pending migrations (mode "auto", the default) or only checks that none are pending ("check",
// where a migration Job applies them before the service rolls out and several replicas start at once).
func (c *Client) PrepareSchema(ctx context.Context, mode string) error {
	switch mode {
	case "", "auto":
		return c.EnsureSchema(ctx)
	case "check":
		return c.CheckSchema(ctx)
	default:
		return fmt.Errorf("clickhouse: unknown migrate mode %q (auto or check)", mode)
	}
}

// Exec runs a statement that returns no rows.
func (c *Client) Exec(ctx context.Context, sql string) error {
	_, err := c.do(ctx, url.Values{}, sql)
	return err
}

// ExecParams runs a statement that returns no rows, with named parameters.
func (c *Client) ExecParams(ctx context.Context, sql string, params map[string]string) error {
	q := url.Values{}
	for k, v := range params {
		q.Set("param_"+k, v)
	}
	_, err := c.do(ctx, q, sql)
	return err
}

// InsertJSONEachRow inserts rows given as newline-separated JSON objects.
func (c *Client) InsertJSONEachRow(ctx context.Context, table string, rows []byte) error {
	q := url.Values{}
	q.Set("query", "INSERT INTO "+table+" FORMAT JSONEachRow")
	_, err := c.do(ctx, q, string(rows))
	return err
}

// Query runs a SELECT with named parameters and returns the JSONEachRow output.
func (c *Client) Query(ctx context.Context, sql string, params map[string]string) ([]byte, error) {
	q := url.Values{}
	for k, v := range params {
		q.Set("param_"+k, v)
	}
	return c.do(ctx, q, sql+" FORMAT JSONEachRow")
}

// QueryTo runs a SELECT and copies its result, in the given ClickHouse output format (for example CSVWithNames),
// to w without holding it in memory. wait_end_of_query makes ClickHouse finish the query before sending, so an
// error becomes an HTTP error instead of a truncated file that looks complete.
func (c *Client) QueryTo(ctx context.Context, sql string, params map[string]string, format string, w io.Writer) error {
	q := url.Values{}
	for k, v := range params {
		q.Set("param_"+k, v)
	}
	q.Set("wait_end_of_query", "1")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL+"/?"+q.Encode(), bytes.NewBufferString(sql+" FORMAT "+format))
	if err != nil {
		return err
	}
	req.Header.Set("X-ClickHouse-User", c.User)
	req.Header.Set("X-ClickHouse-Key", c.Password)
	client := *c.HTTP
	client.Timeout = 10 * time.Minute // exports can be long; the request context still bounds them
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("clickhouse: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("clickhouse: status %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	_, err = io.Copy(w, resp.Body)
	return err
}

func (c *Client) do(ctx context.Context, q url.Values, body string) ([]byte, error) {
	endpoint := c.URL + "/"
	if len(q) > 0 {
		endpoint += "?" + q.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewBufferString(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-ClickHouse-User", c.User)
	req.Header.Set("X-ClickHouse-Key", c.Password)
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return nil, fmt.Errorf("clickhouse: %w", err)
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("clickhouse: status %d: %s", resp.StatusCode, strings.TrimSpace(string(out)))
	}
	return out, nil
}
