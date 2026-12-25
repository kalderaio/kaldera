package registry

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/migrate"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
	"github.com/openkaldera/kaldera/shared/durable"
)

// errConflict means another writer committed first; the change is retried on the newer document.
var errConflict = errors.New("registry: the document changed underneath this write")

// Backend persists the network document with a version that grows by one on every commit.
type Backend interface {
	// Load returns the stored document and its version; found is false when nothing is stored yet.
	Load(ctx context.Context) (doc *wire.NetworkDocument, version int64, found bool, err error)
	// Version is the stored version, cheap enough to call on every read.
	Version(ctx context.Context) (int64, error)
	// Commit stores doc as the version after prev (prev 0: the first document). It returns errConflict if the
	// stored version is no longer prev. Open uses it to seed.
	Commit(ctx context.Context, prev int64, doc *wire.NetworkDocument) (int64, error)
	// Update applies one change while holding the backend's write lock, so writers from every replica queue
	// instead of racing. fn gets the latest document (cached if version is still current) and returns the next one.
	Update(ctx context.Context, cached *wire.NetworkDocument, version int64,
		fn func(latest *wire.NetworkDocument) (*wire.NetworkDocument, error)) (*wire.NetworkDocument, int64, error)
	Ping(ctx context.Context) error
	Close()
}

// Blobs stores attachment content by SHA-256.
type Blobs interface {
	// Put stores data under sha. Storing the same content again is harmless.
	Put(ctx context.Context, sha string, data []byte, contentType string) error
	// Open returns ErrNotFound when there is no such blob.
	Open(ctx context.Context, sha string) (io.ReadCloser, error)
	// Delete erases a blob; deleting one that is not there is not an error.
	Delete(ctx context.Context, sha string) error
}

// --- file and directory (one replica, development) ------------------------------------------------------

// FileBackend keeps the document in a JSON file. Only one process may use it.
type FileBackend struct {
	Path    string
	mu      sync.Mutex
	version int64
}

func (f *FileBackend) Load(context.Context) (*wire.NetworkDocument, int64, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if _, err := os.Stat(f.Path); errors.Is(err, os.ErrNotExist) {
		return nil, 0, false, nil
	}
	d, err := Load(f.Path)
	if err != nil {
		return nil, 0, false, err
	}
	if f.version == 0 {
		f.version = 1
	}
	return d, f.version, true, nil
}

func (f *FileBackend) Version(context.Context) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.version, nil
}

func (f *FileBackend) Commit(_ context.Context, prev int64, doc *wire.NetworkDocument) (int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if prev != f.version {
		return 0, errConflict
	}
	if err := durable.WriteJSON(f.Path, doc); err != nil {
		return 0, err
	}
	f.version++
	return f.version, nil
}

func (f *FileBackend) Update(_ context.Context, cached *wire.NetworkDocument, version int64,
	fn func(*wire.NetworkDocument) (*wire.NetworkDocument, error)) (*wire.NetworkDocument, int64, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if version != f.version {
		return nil, 0, errConflict // one process owns the file, so this is a caller bug
	}
	next, err := fn(cached)
	if err != nil {
		return nil, 0, err
	}
	if err := durable.WriteJSON(f.Path, next); err != nil {
		return nil, 0, err
	}
	f.version++
	return next, f.version, nil
}

func (f *FileBackend) Ping(context.Context) error { return nil }
func (f *FileBackend) Close()                     {}

// DirBlobs keeps blobs as files named by their hash.
type DirBlobs struct{ Dir string }

func (d DirBlobs) Put(_ context.Context, sha string, data []byte, _ string) error {
	p := filepath.Join(d.Dir, sha)
	if _, err := os.Stat(p); err == nil {
		return nil
	}
	if err := os.MkdirAll(d.Dir, 0o750); err != nil {
		return err
	}
	return writeFileAtomic(p, data)
}

func (d DirBlobs) Open(_ context.Context, sha string) (io.ReadCloser, error) {
	f, err := os.Open(filepath.Join(d.Dir, sha))
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotFound
	}
	return f, err
}

func (d DirBlobs) Delete(_ context.Context, sha string) error {
	err := os.Remove(filepath.Join(d.Dir, sha))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// --- PostgreSQL and the object store (any number of replicas) ----------------------------------------

//go:embed migrations/*.sql
var migrationFiles embed.FS

const lockKeyRegistry = 0x63646e03 // "cdn" 03

// Migrations returns the embedded migrations, checked for layout and lint.
func Migrations() ([]migrate.Migration, error) {
	ms, err := migrate.Load(migrationFiles, "migrations")
	if err != nil {
		return nil, err
	}
	for _, m := range ms {
		if err := migrate.Lint(m, migrate.Postgres); err != nil {
			return nil, err
		}
	}
	return ms, nil
}

func migrator(pool *pgxpool.Pool) *migrate.PG {
	return &migrate.PG{Pool: pool, Table: "registry_schema_migrations", LockKey: lockKeyRegistry}
}

// MigrateCommand runs "registry migrate up|status|check" against dsn.
func MigrateCommand(ctx context.Context, dsn, action string, out io.Writer) int {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		fmt.Fprintln(out, "connect:", err)
		return 1
	}
	defer pool.Close()
	ms, err := Migrations()
	if err != nil {
		fmt.Fprintln(out, err)
		return 1
	}
	return migrate.Command(ctx, migrator(pool), ms, action, out)
}

type PGBackend struct{ db *pgxpool.Pool }

// OpenPG connects. mode is "auto" (apply pending migrations) or "check" (refuse a schema that is behind).
func OpenPG(ctx context.Context, dsn, mode string) (*PGBackend, error) {
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		return nil, err
	}
	ms, err := Migrations()
	if err == nil {
		switch mode {
		case "", "auto":
			_, err = migrator(pool).Up(ctx, ms)
		case "check":
			err = migrator(pool).Check(ctx, ms)
		default:
			err = fmt.Errorf("registry: migrate mode must be auto or check, not %q", mode)
		}
	}
	if err != nil {
		pool.Close()
		return nil, err
	}
	return &PGBackend{db: pool}, nil
}

func (p *PGBackend) Load(ctx context.Context) (*wire.NetworkDocument, int64, bool, error) {
	var d wire.NetworkDocument
	var v int64
	err := p.db.QueryRow(ctx, `SELECT version, doc FROM registry_document WHERE id = 1`).Scan(&v, &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, false, nil
	}
	if err != nil {
		return nil, 0, false, err
	}
	return &d, v, true, nil
}

func (p *PGBackend) Version(ctx context.Context) (int64, error) {
	var v int64
	err := p.db.QueryRow(ctx, `SELECT version FROM registry_document WHERE id = 1`).Scan(&v)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	return v, err
}

func (p *PGBackend) Commit(ctx context.Context, prev int64, doc *wire.NetworkDocument) (int64, error) {
	var v int64
	var err error
	if prev == 0 {
		err = p.db.QueryRow(ctx, `INSERT INTO registry_document (id, version, doc) VALUES (1, 1, $1)
			ON CONFLICT (id) DO NOTHING RETURNING version`, doc).Scan(&v)
	} else {
		err = p.db.QueryRow(ctx, `UPDATE registry_document SET version = version + 1, doc = $2, updated_at = now()
			WHERE id = 1 AND version = $1 RETURNING version`, prev, doc).Scan(&v)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, errConflict
	}
	return v, err
}

func (p *PGBackend) Update(ctx context.Context, cached *wire.NetworkDocument, version int64,
	fn func(*wire.NetworkDocument) (*wire.NetworkDocument, error)) (*wire.NetworkDocument, int64, error) {
	tx, err := p.db.Begin(ctx)
	if err != nil {
		return nil, 0, err
	}
	defer tx.Rollback(ctx)
	var v int64
	// The row lock queues writers from every replica; readers are not blocked.
	if err := tx.QueryRow(ctx, `SELECT version FROM registry_document WHERE id = 1 FOR UPDATE`).Scan(&v); err != nil {
		return nil, 0, err
	}
	latest := cached
	if v != version {
		var d wire.NetworkDocument
		if err := tx.QueryRow(ctx, `SELECT doc FROM registry_document WHERE id = 1`).Scan(&d); err != nil {
			return nil, 0, err
		}
		latest = &d
	}
	next, err := fn(latest)
	if err != nil {
		return nil, 0, err
	}
	if _, err := tx.Exec(ctx, `UPDATE registry_document SET version = $1, doc = $2, updated_at = now() WHERE id = 1`, v+1, next); err != nil {
		return nil, 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, 0, err
	}
	return next, v + 1, nil
}

// Inventory stores the stream inventory in the same database.
func (p *PGBackend) Inventory() settingsdoc.Backend {
	return &settingsdoc.PG{Pool: p.db, Table: "registry_inventory"}
}

func (p *PGBackend) Ping(ctx context.Context) error { return p.db.Ping(ctx) }
func (p *PGBackend) Close()                         { p.db.Close() }

// S3Blobs keeps blobs in a bucket under blobs/<sha256>.
type S3Blobs struct{ Bucket *objectstore.Bucket }

func (s S3Blobs) Put(ctx context.Context, sha string, data []byte, contentType string) error {
	key := "blobs/" + sha
	if ok, err := s.Bucket.Exists(ctx, key); err != nil || ok {
		return err
	}
	return s.Bucket.Put(ctx, key, data, contentType)
}

func (s S3Blobs) Open(ctx context.Context, sha string) (io.ReadCloser, error) {
	rc, err := s.Bucket.Open(ctx, "blobs/"+sha)
	if errors.Is(err, objectstore.ErrNotFound) {
		return nil, ErrNotFound
	}
	return rc, err
}

func (s S3Blobs) Delete(ctx context.Context, sha string) error {
	return s.Bucket.Delete(ctx, "blobs/"+sha) // S3 deletes are idempotent
}

// Leader locks: one registry replica publishes change events, one follows other regions.
const (
	lockKeyPublisher  = 0x63646e13
	lockKeyReplicator = 0x63646e14
)

func (p *PGBackend) Leader(ctx context.Context) (func(), error) {
	return p.LeaderFor(ctx, lockKeyPublisher)
}

func (p *PGBackend) ReplicatorLeader(ctx context.Context) (func(), error) {
	return p.LeaderFor(ctx, lockKeyReplicator)
}

// LeaderFor blocks until this process holds the advisory lock key, and returns its release. The lock lives on one
// connection: if the process dies, PostgreSQL releases it and another replica takes over.
func (p *PGBackend) LeaderFor(ctx context.Context, key int64) (func(), error) {
	conn, err := p.db.Acquire(ctx)
	if err != nil {
		return nil, err
	}
	for {
		var got bool
		if err := conn.QueryRow(ctx, `SELECT pg_try_advisory_lock($1)`, key).Scan(&got); err != nil {
			conn.Release()
			return nil, err
		}
		if got {
			return func() {
				_, _ = conn.Exec(context.Background(), `SELECT pg_advisory_unlock($1)`, key)
				conn.Release()
			}, nil
		}
		select {
		case <-ctx.Done():
			conn.Release()
			return nil, ctx.Err()
		case <-time.After(5 * time.Second):
		}
	}
}
