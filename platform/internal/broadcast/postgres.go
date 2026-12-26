package broadcast

import (
	"context"
	"embed"
	"io"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

var schema = docstore.Schema{Service: "broadcast", Files: migrationFiles, MigrateLock: 0x63646e40, WriteLock: 0x63646e41}

func MigrateCommand(ctx context.Context, dsn, action string, out io.Writer) int {
	return schema.MigrateCommand(ctx, dsn, action, out)
}

func OpenPG(ctx context.Context, dsn, mode string) (*docstore.Postgres, error) {
	return schema.Open(ctx, dsn, mode)
}
