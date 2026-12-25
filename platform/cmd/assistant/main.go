// Command assistant serves the AI assistant: conversations about one deployment's data, answered by a model provider
// through the platform's own read routes with the person's delegated token.
//
//	assistant                    serve
//	assistant migrate up|status|check
//
//	ASSISTANT_ADDR               default :8128
//	ASSISTANT_DATABASE_URL       required in production; without it, conversations are kept in memory
//	ASSISTANT_MIGRATE            auto (default) or check
//	ASSISTANT_SETTINGS_FILE      without a database, where settings are kept (default .state/assistant/settings.json)
//	ASSISTANT_SEED               settings export written when the database holds none (default deploy/local/config/assistant.json)
//	ASSISTANT_IAM_URL            IAM, which delegates the person's token for a turn's tools
//	ASSISTANT_SERVICES           the tools' services by contract: events=http://events,platform=http://dataapi,…
//	ASSISTANT_TOKEN              the service's own token (service:assistant), or ASSISTANT_TOKEN_FILE, read on every use
//	ASSISTANT_PROVIDER_KEY_FILE  the Claude API key or the on-site model server's token, read on every request
//	ASSISTANT_RETENTION_INTERVAL default 1h
//	SETTINGS_INTERVAL            default 5s
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_KEYS_URL, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE, AUTHZ_APPS_URL, AUTHZ_APPS_TOKEN_FILE
package main

import (
	"context"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/assistant"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/server"
	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func main() {
	server.SetupLogging("assistant")
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	dsn := os.Getenv("ASSISTANT_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "" {
			os.Exit(assistant.Schema().Command(ctx, dsn, os.Args[2], os.Stdout))
		}
		fmt.Fprintln(os.Stderr, "usage: ASSISTANT_DATABASE_URL=... assistant [migrate up|status|check]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("ASSISTANT_DATABASE_URL is required in production")
	}
	if prod && os.Getenv("ASSISTANT_IAM_URL") == "" {
		fail("ASSISTANT_IAM_URL is required in production: a turn's tools use the person's token delegated by IAM")
	}
	must(server.RefuseDevSecret("ASSISTANT_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)
	catalogue, err := assistant.LoadCatalogue()
	must(err)

	services, err := assistant.ParseServices(os.Getenv("ASSISTANT_SERVICES"))
	must(err)
	for name := range services {
		if !slices.Contains(catalogue.Egress, name) {
			fail("ASSISTANT_SERVICES: no tool calls " + name)
		}
	}
	if missing := slices.DeleteFunc(slices.Clone(catalogue.Egress), func(n string) bool { return services[n] != "" }); len(missing) > 0 {
		slog.Warn("assistant: tools of services without a URL are not offered", "services", missing)
	}
	tools := &assistant.Tools{Catalogue: catalogue, Services: services, HTTP: &http.Client{Timeout: 30 * time.Second}}
	svc := &assistant.Service{Auth: authStore, Authz: az, Catalogue: catalogue, Executor: tools}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	var backend settingsdoc.Backend
	if dsn != "" {
		octx, cancel := context.WithTimeout(ctx, 5*time.Minute)
		pool, err := assistant.Schema().Open(octx, dsn, server.Addr("ASSISTANT_MIGRATE", "auto"))
		cancel()
		must(err)
		pg := &assistant.PG{DB: pool}
		svc.Store = pg
		backend = &settingsdoc.PG{Pool: pool, Table: assistant.SettingsTable}
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("assistant: no ASSISTANT_DATABASE_URL; conversations are kept in memory and lost on restart")
		svc.Store = assistant.NewMemory()
		file := server.Addr("ASSISTANT_SETTINGS_FILE", ".state/assistant/settings.json")
		must(os.MkdirAll(filepath.Dir(file), 0o750))
		backend = &settingsdoc.File{Path: file}
	}
	svc.Settings = settingsdoc.New(backend)
	seed := server.Addr("ASSISTANT_SEED", "deploy/local/config/assistant.json")
	seeded, err := svc.Settings.SeedFile(ctx, seed, assistant.SettingsKind, assistant.ValidateSettings)
	must(err)
	if seeded {
		slog.Info("assistant settings seeded", "file", seed)
	}
	go svc.Settings.Watch(ctx, settingsInterval(), func(cur map[string]settingsdoc.Entry) {
		s := assistant.SettingsFrom(cur)
		slog.Info("assistant settings applied", "provider", s.Provider.Kind, "version", svc.Settings.Stamp())
	})

	if u := os.Getenv("ASSISTANT_IAM_URL"); u != "" {
		svc.Delegator = &assistant.IAMDelegator{URL: u, Token: os.Getenv("ASSISTANT_TOKEN"), TokenFile: os.Getenv("ASSISTANT_TOKEN_FILE")}
	} else {
		slog.Warn("assistant: no ASSISTANT_IAM_URL; turns are offered no read tools")
	}
	providers := &assistant.Providers{KeyFile: os.Getenv("ASSISTANT_PROVIDER_KEY_FILE")}
	svc.Provider = providers.For
	go svc.RunRetention(ctx, retentionInterval())

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "assistant", Addr: server.Addr("ASSISTANT_ADDR", ":8128"), Ready: ready,
		Details: svc.VersionDetails}, mux))
}

func settingsInterval() time.Duration {
	d, err := time.ParseDuration(server.Addr("SETTINGS_INTERVAL", "5s"))
	if err != nil || d < time.Second {
		return 5 * time.Second
	}
	return d
}

func retentionInterval() time.Duration {
	d, err := time.ParseDuration(server.Addr("ASSISTANT_RETENTION_INTERVAL", "1h"))
	if err != nil || d < time.Minute {
		return time.Hour
	}
	return d
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("assistant", "err", err)
		os.Exit(1)
	}
}
