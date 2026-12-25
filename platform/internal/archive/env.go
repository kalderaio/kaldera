package archive

import (
	"context"
	"errors"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/clickhouse"
	"github.com/openkaldera/kaldera/platform/internal/objectstore"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

// FromEnv opens the archive the environment selects:
//
//	ARCHIVE_BACKEND   sds (default) or s3
//	ARCHIVE_DIR       sds: the root directory, default .state/archive
//	S3_ENDPOINT, S3_BUCKET (default kaldera-waveforms), S3_ACCESS_KEY, S3_SECRET_KEY, S3_REGION (default
//	us-east-1), S3_TLS (true/false), S3_PREFIX (default waveforms/)
//	CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD   s3: the index
func FromEnv(ctx context.Context) (Store, string, error) {
	switch b := strings.ToLower(server.Addr("ARCHIVE_BACKEND", "sds")); b {
	case "sds":
		dir := server.Addr("ARCHIVE_DIR", ".state/archive")
		s, err := OpenSDS(dir)
		return s, "sds:" + dir, err
	case "s3":
		cfg, err := objectstore.ConfigFromEnv("kaldera-waveforms")
		if err != nil {
			return nil, "", err
		}
		objs, err := NewS3Objects(ctx, cfg)
		if err != nil {
			return nil, "", err
		}
		pw := server.Addr("CLICKHOUSE_PASSWORD", "kaldera-dev")
		if err := server.RefuseDevSecret("CLICKHOUSE_PASSWORD", pw); err != nil {
			return nil, "", err
		}
		ch := clickhouse.New(server.Addr("CLICKHOUSE_URL", "http://localhost:18123"), server.Addr("CLICKHOUSE_USER", "kaldera"), pw)
		return &S3{Objects: objs, Idx: &CHIndex{DB: ch}, Prefix: server.Addr("S3_PREFIX", "waveforms/")}, "s3://" + cfg.Bucket, nil
	default:
		return nil, "", errors.New("archive: ARCHIVE_BACKEND must be sds or s3, not " + b)
	}
}
