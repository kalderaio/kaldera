// Command backup copies the platform's data to a second object store, and brings it back. Each run does one thing and
// ends; the CronJobs in deploy/k8s/components/backup run it. The procedures are in docs/operations/backups.md.
//
//	backup copy [-keep 720h] [-settle D -final S] [-immutable] [-accept-shrink] [-fresh TEXT=D,...]
//	                                      copy the source bucket's new objects; delete from the copy what the source
//	                                      has been without for -keep
//	backup verify [-sample 50]            compare the copy with the source; read some objects on both sides
//	backup restore                        copy back what the source bucket lacks; never changes or deletes
//	backup clickhouse [-full-every 168h] [-keep 720h]
//	                                      a ClickHouse backup, full or holding the changes since the last full one
//	backup clickhouse-restore NAME        restore one ("latest" for the newest) into an empty ClickHouse
//	backup openbao [-keep 720h]           a snapshot of OpenBao's Raft storage
//	backup list                           the ClickHouse backups and OpenBao snapshots there are
//
// Environment:
//
//	BACKUP_S3_ENDPOINT, _BUCKET, _ACCESS_KEY, _SECRET_KEY, _REGION, _TLS, _CA_FILE   the second store; the bucket
//	                  must exist
//	S3_ENDPOINT, S3_BUCKET, ...           copy, verify, restore: the source bucket, as the services name it. The copy
//	                  is under <bucket>/ in the second store
//	CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD, CLICKHOUSE_DATABASE (default "default")
//	BACKUP_S3_CLICKHOUSE_ENDPOINT         the second store as the ClickHouse server reaches it, if not the same
//	BAO_ADDR          the active OpenBao node; BAO_CACERT, its CA
//	BAO_TOKEN, or BAO_ROLE (default backup) with BAO_JWT_FILE (default: the pod's service account token)
//	KALDERA_ENV=production   refuses development credentials and plain-text stores
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/backup"
	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

const month = 30 * 24 * time.Hour

func main() {
	server.SetupLogging("backup")
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if len(os.Args) < 2 {
		usage()
	}
	cmds := map[string]func(context.Context, []string) error{
		"copy": copyBucket, "verify": verify, "restore": restore,
		"clickhouse": clickhouseBackup, "clickhouse-restore": clickhouseRestore,
		"openbao": openbao, "list": list,
	}
	run, ok := cmds[os.Args[1]]
	if !ok {
		usage()
	}
	if err := run(ctx, os.Args[2:]); err != nil {
		slog.Error(os.Args[1]+" failed", "err", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: backup copy | verify | restore | clickhouse | clickhouse-restore NAME | openbao | list")
	os.Exit(2)
}

// second opens the store the backups go to.
func second(ctx context.Context) (*objectstore.Bucket, objectstore.Config, error) {
	cfg, err := objectstore.ConfigFromEnvPrefix("BACKUP_", "")
	if err != nil {
		return nil, cfg, err
	}
	cfg.MustExist = true
	b, err := objectstore.New(ctx, cfg)
	return b, cfg, err
}

// pair opens the source bucket and the second store. Only a restore may create the source bucket.
func pair(ctx context.Context, create bool) (*backup.Copier, error) {
	src, err := objectstore.ConfigFromEnv("")
	if err != nil {
		return nil, err
	}
	dst, dcfg, err := second(ctx)
	if err != nil {
		return nil, err
	}
	if src.Endpoint == dcfg.Endpoint {
		if src.Bucket == dcfg.Bucket {
			return nil, errors.New("the second store is the source bucket itself")
		}
		slog.Warn("the second store has the source's address; a loss there loses both", "endpoint", src.Endpoint)
	}
	src.MustExist = !create
	s, err := objectstore.New(ctx, src)
	if err != nil {
		return nil, err
	}
	return &backup.Copier{Src: s, Dst: dst, Name: src.Bucket, Prefix: src.Bucket + "/"}, nil
}

func copyBucket(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("copy", flag.ExitOnError)
	keep := fs.Duration("keep", month, "how long the copy keeps an object the source no longer has")
	settle := fs.Duration("settle", 0, "leave objects younger than this for a later run")
	final := fs.String("final", "", "with -settle: objects whose key ends in this are copied at once")
	immutable := fs.Bool("immutable", false, "objects never change: report one that did, and leave its copy alone")
	accept := fs.Bool("accept-shrink", false, "the source is right to hold less than half of what it held")
	fresh := map[string]time.Duration{}
	fs.Func("fresh", "TEXT=DURATION,...: fail when the source's newest object with TEXT in its key is older", func(s string) error {
		for _, p := range strings.Split(s, ",") {
			text, age, _ := strings.Cut(p, "=")
			d, err := time.ParseDuration(age)
			if err != nil || d <= 0 || text == "" {
				return fmt.Errorf("%q is not TEXT=DURATION", p)
			}
			fresh[text] = d
		}
		return nil
	})
	workers := fs.Int("workers", 4, "objects copied at a time")
	_ = fs.Parse(args)
	c, err := pair(ctx, false)
	if err != nil {
		return err
	}
	c.Keep, c.Settle, c.Final, c.Immutable, c.AcceptShrink, c.Workers = *keep, *settle, *final, *immutable, *accept, *workers
	c.Fresh = fresh
	st, err := c.Run(ctx)
	slog.Info("copy", "bucket", c.Name, "objects", st.Objects, "bytes", st.Bytes, "copied", st.Copied, "copied_bytes", st.CopiedB,
		"waiting", st.Waiting, "gone_from_source", st.Missing, "deleted", st.Deleted, "changed", len(st.Changed), "ok", err == nil)
	return err
}

func verify(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("verify", flag.ExitOnError)
	sample := fs.Int("sample", 50, "how many objects to read on both sides")
	_ = fs.Parse(args)
	c, err := pair(ctx, false)
	if err != nil {
		return err
	}
	st, err := c.Verify(ctx, *sample)
	if err != nil {
		return err
	}
	attrs := []any{"bucket", c.Name, "objects", st.Objects, "not_copied", st.Absent, "read", st.Read, "different", len(st.Differ)}
	if st.Absent > 0 {
		attrs = append(attrs, "oldest_not_copied", st.Oldest.UTC().Format(time.RFC3339))
	}
	slog.Info("verify", attrs...)
	if len(st.Differ) > 0 {
		return fmt.Errorf("%d of %d objects read differ from their copy, the first %s", len(st.Differ), st.Read, st.Differ[0])
	}
	return nil
}

func restore(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("restore", flag.ExitOnError)
	workers := fs.Int("workers", 4, "objects copied at a time")
	_ = fs.Parse(args)
	c, err := pair(ctx, true)
	if err != nil {
		return err
	}
	c.Workers = *workers
	st, err := c.Restore(ctx)
	slog.Info("restore", "bucket", c.Name, "in_copy", st.Objects, "already_there", st.Unchanged, "restored", st.Copied,
		"restored_bytes", st.CopiedB, "ok", err == nil)
	return err
}

func chFromEnv(b *objectstore.Bucket, target objectstore.Config) (*backup.ClickHouse, error) {
	pw := server.Addr("CLICKHOUSE_PASSWORD", "kaldera-dev")
	if err := server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw); err != nil {
		return nil, err
	}
	target.Endpoint = server.Addr("BACKUP_S3_CLICKHOUSE_ENDPOINT", target.Endpoint)
	return &backup.ClickHouse{
		DB:       clickhouse.New(server.Addr("CLICKHOUSE_URL", "http://localhost:18123"), server.Addr("CLICKHOUSE_USER", "kaldera"), pw),
		Database: server.Addr("CLICKHOUSE_DATABASE", "default"), Store: b, Target: target, Prefix: "clickhouse/",
	}, nil
}

func clickhouseBackup(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("clickhouse", flag.ExitOnError)
	full := fs.Duration("full-every", 7*24*time.Hour, "how often a full backup is taken")
	keep := fs.Duration("keep", month, "how far back a restore can go")
	_ = fs.Parse(args)
	b, cfg, err := second(ctx)
	if err != nil {
		return err
	}
	c, err := chFromEnv(b, cfg)
	if err != nil {
		return err
	}
	c.FullEvery, c.Keep = *full, *keep
	s, deleted, err := c.Run(ctx)
	if err != nil {
		return err
	}
	slog.Info("clickhouse", "backup", s.Name, "deleted", deleted)
	return nil
}

func clickhouseRestore(ctx context.Context, args []string) error {
	if len(args) != 1 {
		usage()
	}
	b, cfg, err := second(ctx)
	if err != nil {
		return err
	}
	c, err := chFromEnv(b, cfg)
	if err != nil {
		return err
	}
	s, err := c.Restore(ctx, args[0])
	if err != nil {
		return err
	}
	slog.Info("clickhouse restored", "backup", s.Name, "taken_at", s.At.Format(time.RFC3339))
	return nil
}

func openbao(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("openbao", flag.ExitOnError)
	keep := fs.Duration("keep", month, "how long snapshots are kept")
	_ = fs.Parse(args)
	addr := os.Getenv("BAO_ADDR")
	if addr == "" {
		return errors.New("BAO_ADDR is required")
	}
	if server.Production() && !strings.HasPrefix(addr, "https://") {
		return errors.New("BAO_ADDR must be https with KALDERA_ENV=production")
	}
	dst, _, err := second(ctx)
	if err != nil {
		return err
	}
	b := &backup.OpenBao{URL: addr, Token: os.Getenv("BAO_TOKEN"), Role: server.Addr("BAO_ROLE", "backup"), Store: dst, Prefix: "openbao/", Keep: *keep}
	if b.Token == "" {
		jwt, err := os.ReadFile(server.Addr("BAO_JWT_FILE", "/var/run/secrets/kubernetes.io/serviceaccount/token"))
		if err != nil {
			return fmt.Errorf("BAO_TOKEN is not set and there is no service account token: %w", err)
		}
		b.JWT = strings.TrimSpace(string(jwt))
	}
	tr := http.DefaultTransport.(*http.Transport).Clone()
	if ca := os.Getenv("BAO_CACERT"); ca != "" {
		pem, err := os.ReadFile(ca)
		if err != nil {
			return err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return fmt.Errorf("no certificates in %s", ca)
		}
		tr.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	}
	b.HTTP = &http.Client{Transport: tr, Timeout: 30 * time.Minute}
	key, size, deleted, err := b.Run(ctx)
	if err != nil {
		return err
	}
	slog.Info("openbao", "snapshot", key, "bytes", size, "deleted", deleted)
	return nil
}

func list(ctx context.Context, _ []string) error {
	b, _, err := second(ctx)
	if err != nil {
		return err
	}
	sets, err := (&backup.ClickHouse{Store: b, Prefix: "clickhouse/"}).List(ctx)
	if err != nil {
		return err
	}
	for _, s := range sets {
		note := ""
		if !s.Complete {
			note = "  incomplete"
		}
		fmt.Printf("clickhouse  %s%s\n", s.Name, note)
	}
	snaps, err := (&backup.OpenBao{Store: b, Prefix: "openbao/"}).List(ctx)
	if err != nil {
		return err
	}
	for _, k := range snaps {
		fmt.Printf("openbao     %s\n", strings.TrimPrefix(k, "openbao/"))
	}
	return nil
}
