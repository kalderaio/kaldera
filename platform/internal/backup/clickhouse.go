package backup

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
)

type Backups interface {
	Store
	Dirs(ctx context.Context, prefix string) ([]string, error)
	Exists(ctx context.Context, key string) (bool, error)
}

// ClickHouse backs up one database with the server's own BACKUP. Each increment builds on the last full backup.
type ClickHouse struct {
	DB        *clickhouse.Client
	Database  string
	Store     Backups
	Target    objectstore.Config // the store as the ClickHouse server reaches it
	Prefix    string             // for example clickhouse/
	FullEvery time.Duration
	Keep      time.Duration
	Poll      time.Duration // default 5 s
	Now       func() time.Time
}

const stamp = "20060102T150405Z"

// A name is <time>-full, or <time>-on-<time of the full backup it needs>.
var backupName = regexp.MustCompile(`^(\d{8}T\d{6}Z)-(?:full|on-(\d{8}T\d{6}Z))$`)

type Set struct {
	Name     string
	At       time.Time
	Full     time.Time // the full backup it needs; At for a full one
	Complete bool
}

func (c *ClickHouse) List(ctx context.Context) ([]Set, error) {
	dirs, err := c.Store.Dirs(ctx, c.Prefix)
	if err != nil {
		return nil, fmt.Errorf("backup: list ClickHouse backups: %w", err)
	}
	var out []Set
	for _, d := range dirs {
		name := strings.TrimSuffix(strings.TrimPrefix(d, c.Prefix), "/")
		m := backupName.FindStringSubmatch(name)
		if m == nil {
			continue
		}
		s := Set{Name: name}
		if s.At, err = time.Parse(stamp, m[1]); err != nil {
			continue
		}
		s.Full = s.At
		if m[2] != "" {
			if s.Full, err = time.Parse(stamp, m[2]); err != nil {
				continue
			}
		}
		// ClickHouse writes .backup last.
		if s.Complete, err = c.Store.Exists(ctx, d+".backup"); err != nil {
			return nil, err
		}
		if !s.Complete {
			// Some stores still list a directory whose objects were deleted.
			if left, err := c.Store.List(ctx, d); err != nil {
				return nil, err
			} else if len(left) == 0 {
				continue
			}
		}
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out, nil
}

func (c *ClickHouse) Run(ctx context.Context) (Set, int, error) {
	now := time.Now
	if c.Now != nil {
		now = c.Now
	}
	at := now().UTC().Truncate(time.Second)
	sets, err := c.List(ctx)
	if err != nil {
		return Set{}, 0, err
	}
	next := Set{Name: at.Format(stamp) + "-full", At: at, Full: at}
	settings := ""
	if full, ok := newestFull(sets); ok && at.Sub(full.At) < c.FullEvery-time.Hour { // an hour early, as runs start a little apart
		next = Set{Name: at.Format(stamp) + "-on-" + full.At.Format(stamp), At: at, Full: full.At}
		settings = " SETTINGS base_backup = " + c.target(full.Name)
	}
	if err := c.async(ctx, "BACKUP DATABASE "+ident(c.Database)+" TO "+c.target(next.Name)+settings); err != nil {
		return next, 0, err
	}
	next.Complete = true
	n := 0
	for _, s := range expired(append(sets, next), at, c.Keep) {
		if err := c.remove(ctx, s.Name); err != nil {
			return next, n, err
		}
		n++
	}
	return next, n, nil
}

func newestFull(sets []Set) (Set, bool) {
	for i := len(sets) - 1; i >= 0; i-- {
		if s := sets[i]; s.Complete && s.Full.Equal(s.At) {
			return s, true
		}
	}
	return Set{}, false
}

// expired drops a chain once the next full backup is older than keep, so any day of the last keep stays restorable.
func expired(sets []Set, now time.Time, keep time.Duration) []Set {
	var fulls []time.Time
	for _, s := range sets {
		if s.Complete && s.Full.Equal(s.At) {
			fulls = append(fulls, s.At)
		}
	}
	var out []Set
	for _, s := range sets {
		if !s.Complete {
			if now.Sub(s.At) > 48*time.Hour {
				out = append(out, s)
			}
			continue
		}
		for _, f := range fulls {
			if f.After(s.Full) && now.Sub(f) > keep {
				out = append(out, s)
				break
			}
		}
	}
	return out
}

func (c *ClickHouse) remove(ctx context.Context, name string) error {
	dir := c.Prefix + name + "/"
	// The marker goes first, so a half-deleted backup is never taken for a whole one.
	if err := c.Store.Delete(ctx, dir+".backup"); err != nil {
		return fmt.Errorf("backup: delete %s: %w", name, err)
	}
	objs, err := c.Store.List(ctx, dir)
	if err != nil {
		return err
	}
	for _, o := range objs {
		if err := c.Store.Delete(ctx, o.Key); err != nil {
			return fmt.Errorf("backup: delete %s: %w", o.Key, err)
		}
	}
	return nil
}

// Restore restores a named backup, or "latest". ClickHouse itself refuses when a table already has rows.
func (c *ClickHouse) Restore(ctx context.Context, name string) (Set, error) {
	sets, err := c.List(ctx)
	if err != nil {
		return Set{}, err
	}
	for i := len(sets) - 1; i >= 0; i-- {
		s := sets[i]
		if !s.Complete || name != "latest" && s.Name != name {
			continue
		}
		settings := ""
		if !s.Full.Equal(s.At) {
			settings = " SETTINGS base_backup = " + c.target(s.Full.Format(stamp)+"-full")
		}
		return s, c.async(ctx, "RESTORE DATABASE "+ident(c.Database)+" FROM "+c.target(s.Name)+settings)
	}
	return Set{}, fmt.Errorf("backup: no complete ClickHouse backup %q", name)
}

// ClickHouse masks these keys in its logs.
func (c *ClickHouse) target(name string) string {
	scheme := "http"
	if c.Target.TLS {
		scheme = "https"
	}
	u := fmt.Sprintf("%s://%s/%s/%s%s", scheme, c.Target.Endpoint, c.Target.Bucket, c.Prefix, name)
	return "S3(" + quote(u) + ", " + quote(c.Target.AccessKey) + ", " + quote(c.Target.SecretKey) + ")"
}

func (c *ClickHouse) async(ctx context.Context, sql string) error {
	op, _, _ := strings.Cut(sql, " ")
	out, err := c.DB.Query(ctx, sql+" ASYNC", nil)
	if err != nil {
		return fmt.Errorf("backup: ClickHouse %s: %w", op, err)
	}
	var started struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(out), &started); err != nil || started.ID == "" {
		return fmt.Errorf("backup: ClickHouse %s gave no id: %q", op, out)
	}
	poll := c.Poll
	if poll <= 0 {
		poll = 5 * time.Second
	}
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(poll):
		}
		var r struct {
			Status string `json:"status"`
			Error  string `json:"error"`
		}
		out, err := c.DB.Query(ctx, "SELECT toString(status) AS status, error FROM system.backups WHERE id = {id:String}", map[string]string{"id": started.ID})
		if err == nil && len(bytes.TrimSpace(out)) == 0 {
			// system.backups is in memory: the server restarted and the operation with it.
			return fmt.Errorf("backup: ClickHouse forgot the %s; it restarted meanwhile", op)
		}
		if err == nil {
			err = json.Unmarshal(bytes.TrimSpace(out), &r)
		}
		if err != nil {
			if failures++; failures >= 10 {
				return fmt.Errorf("backup: ClickHouse %s status: %w", op, err)
			}
			continue
		}
		failures = 0
		switch r.Status {
		case "BACKUP_CREATED", "RESTORED":
			return nil
		case "CREATING_BACKUP", "RESTORING":
		default:
			msg, _, _ := strings.Cut(r.Error, ", Stack trace")
			return errors.New("backup: ClickHouse " + op + ": " + r.Status + ": " + msg)
		}
	}
}

func quote(s string) string {
	return "'" + strings.NewReplacer(`\`, `\\`, `'`, `\'`).Replace(s) + "'"
}

func ident(s string) string {
	return "`" + strings.NewReplacer(`\`, `\\`, "`", "\\`").Replace(s) + "`"
}
