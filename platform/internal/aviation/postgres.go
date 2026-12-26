package aviation

import (
	"context"
	"embed"
	"io"

	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

//go:embed migrations/*.sql
var migrationFiles embed.FS

var schema = docstore.Schema{Service: "aviation", Files: migrationFiles, MigrateLock: 0x61766930, WriteLock: 0x61766931}

func MigrateCommand(ctx context.Context, dsn, action string, out io.Writer) int {
	return schema.MigrateCommand(ctx, dsn, action, out)
}

func OpenPG(ctx context.Context, dsn, mode string) (*docstore.Postgres, error) {
	return schema.Open(ctx, dsn, mode)
}
