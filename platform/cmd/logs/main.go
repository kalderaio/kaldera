// Command logs answers log queries for the console from Loki; reading needs log_reader on the platform. Stations
// push their own lines with their device token.
//
//	LOGS_ADDR      default :8103
//	LOKI_URL       default http://localhost:3100
//	LOKI_TENANT    sent as X-Scope-OrgID when set
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE
package main

import (
	"log/slog"
	"net/http"
	"os"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/logs"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("logs")
	authStore, err := auth.FromEnv()
	if err != nil {
		slog.Error("logs", "err", err)
		os.Exit(1)
	}
	az, err := authz.FromEnv()
	if err != nil {
		slog.Error("logs", "err", err)
		os.Exit(1)
	}
	loki := &logs.Loki{
		URL:    server.Addr("LOKI_URL", "http://localhost:3100"),
		Tenant: os.Getenv("LOKI_TENANT"),
		HTTP:   &http.Client{Timeout: 20 * time.Second},
	}
	svc := &logs.Service{Loki: loki, Auth: authStore, Authz: az}
	mux := http.NewServeMux()
	svc.Routes(mux)
	err = server.RunWith(server.Options{Name: "logs", Addr: server.Addr("LOGS_ADDR", ":8103"),
		Ready: []server.Check{{Name: "loki", Func: loki.Ready}, {Name: "authz", Func: az.Ready}}}, mux)
	if err != nil {
		slog.Error("logs", "err", err)
		os.Exit(1)
	}
}
