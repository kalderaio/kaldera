// Command broadcast serves contacts, templates, channels and broadcasts, and sends them.
//
//	broadcast                    serve (with the dispatcher)
//	broadcast migrate up|status|check
//	broadcast seed               write the demo's contacts, templates, channels and broadcasts (idempotent)
//
//	BROADCAST_ADDR                       default :8114
//	BROADCAST_DATABASE_URL               required in production; without it, everything is kept in memory
//	BROADCAST_MIGRATE                    auto (default) or check
//	BROADCAST_PROVIDERS                  which provider sends each channel, such as
//	                                     "email=smtp,whatsapp=whatsapp_cloud,sms=sms_http,telegram=telegram_bot";
//	                                     a channel not named is simulated (nothing leaves)
//	BROADCAST_SECRETS_KEY_FILE           32-byte key sealing channel secrets written through the API; without it
//	                                     only references (ref:env:BROADCAST_…, ref:file:NAME) are accepted
//	BROADCAST_SECRETS_DIR                where ref:file: secrets are read; default /var/run/secrets/broadcast
//	BROADCAST_SMTP_PLAIN                 true lets SMTP run without TLS (a local relay; refused in production)
//	BROADCAST_WHATSAPP_API               default https://graph.facebook.com/v21.0
//	BROADCAST_SMS_URL, BROADCAST_SMS_ACCOUNT  the SMS gateway's message endpoint and account (basic-auth user)
//	BROADCAST_TELEGRAM_API               default https://api.telegram.org
//	BROADCAST_PUBLIC_URL                 this service as providers call it, e.g. https://platform.example.org/api/broadcast
//	BROADCAST_WEBHOOK_SECRET_FILE        HMAC secret of simulated callbacks (/v1/webhooks/simulated)
//	BROADCAST_WHATSAPP_APP_SECRET_FILE, BROADCAST_WHATSAPP_VERIFY_TOKEN_FILE, BROADCAST_TELEGRAM_WEBHOOK_SECRET_FILE
//	BROADCAST_DISPATCH_EVERY             how often the dispatcher looks for due messages; default 500ms
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE, AUTHZ_APPS_URL, AUTHZ_APPS_TOKEN_FILE
package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/broadcast"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("broadcast")
	ctx := context.Background()
	dsn := os.Getenv("BROADCAST_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(broadcast.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: BROADCAST_DATABASE_URL=... broadcast [migrate up|status|check | seed]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("BROADCAST_DATABASE_URL is required in production")
	}
	must(server.RefuseDevSecret("BROADCAST_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &broadcast.Service{Auth: authStore, Authz: az, Resolver: broadcast.SecretResolver{Dir: server.Addr("BROADCAST_SECRETS_DIR", "/var/run/secrets/broadcast")}}
	if f := os.Getenv("BROADCAST_SECRETS_KEY_FILE"); f != "" {
		key, err := os.ReadFile(f)
		must(err)
		svc.Sealer, err = broadcast.NewSealer(key)
		must(err)
	} else {
		slog.Warn("broadcast: no BROADCAST_SECRETS_KEY_FILE; channel secrets can only be given as references (ref:env:…, ref:file:…)")
	}
	svc.Providers, err = providers(prod)
	must(err)
	svc.Webhooks = broadcast.WebhookSecrets{PublicURL: os.Getenv("BROADCAST_PUBLIC_URL"), Simulated: secretFile("BROADCAST_WEBHOOK_SECRET_FILE"),
		WhatsAppAppSecret: secretFile("BROADCAST_WHATSAPP_APP_SECRET_FILE"), WhatsAppVerifyToken: secretFile("BROADCAST_WHATSAPP_VERIFY_TOKEN_FILE"),
		Telegram: secretFile("BROADCAST_TELEGRAM_WEBHOOK_SECRET_FILE")}

	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := broadcast.OpenPG(ctx, dsn, os.Getenv("BROADCAST_MIGRATE"))
		must(err)
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("broadcast: no BROADCAST_DATABASE_URL; contacts and broadcasts are kept in memory and lost on restart")
		svc.Store = broadcast.NewMemoryStore()
	}
	every := 500 * time.Millisecond
	if v := os.Getenv("BROADCAST_DISPATCH_EVERY"); v != "" {
		if every, err = time.ParseDuration(v); err != nil || every < 100*time.Millisecond {
			fail("BROADCAST_DISPATCH_EVERY must be a duration of at least 100ms")
		}
	}
	jobs, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go svc.RunDispatcher(jobs, every)
	go svc.RunJobs(jobs, 5*time.Second)

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "broadcast", Addr: server.Addr("BROADCAST_ADDR", ":8114"), Ready: ready}, mux))
}

// providers reads BROADCAST_PROVIDERS: the channels sent for real, each by its adapter.
func providers(prod bool) (map[string]broadcast.Provider, error) {
	out := map[string]broadcast.Provider{}
	spec := strings.TrimSpace(os.Getenv("BROADCAST_PROVIDERS"))
	for _, part := range strings.Split(spec, ",") {
		if strings.TrimSpace(part) == "" {
			continue
		}
		ch, name, _ := strings.Cut(strings.TrimSpace(part), "=")
		var p broadcast.Provider
		switch ch + "=" + name {
		case "email=smtp":
			plain := os.Getenv("BROADCAST_SMTP_PLAIN") == "true"
			if plain && prod {
				return nil, fmt.Errorf("BROADCAST_SMTP_PLAIN is refused in production")
			}
			p = broadcast.SMTP{Plain: plain}
		case "whatsapp=whatsapp_cloud":
			p = broadcast.WhatsAppCloud{API: server.Addr("BROADCAST_WHATSAPP_API", "https://graph.facebook.com/v21.0")}
		case "sms=sms_http":
			u := os.Getenv("BROADCAST_SMS_URL")
			if u == "" {
				return nil, fmt.Errorf("sms=sms_http needs BROADCAST_SMS_URL")
			}
			cb := ""
			if pub := os.Getenv("BROADCAST_PUBLIC_URL"); pub != "" {
				cb = strings.TrimRight(pub, "/") + "/v1/webhooks/sms"
			}
			p = broadcast.SMSGateway{URL: u, Account: os.Getenv("BROADCAST_SMS_ACCOUNT"), Callback: cb}
		case "telegram=telegram_bot":
			p = broadcast.TelegramBot{API: server.Addr("BROADCAST_TELEGRAM_API", "https://api.telegram.org")}
		case ch + "=simulated":
			continue
		default:
			return nil, fmt.Errorf("BROADCAST_PROVIDERS: unknown %q", part)
		}
		out[ch] = p
	}
	for _, ch := range []string{"whatsapp", "email", "sms", "telegram"} {
		if _, ok := out[ch]; !ok {
			slog.Warn("broadcast: channel is simulated: its messages never leave the platform", "channel", ch)
		}
	}
	return out, nil
}

func secretFile(env string) string {
	f := os.Getenv(env)
	if f == "" {
		return ""
	}
	b, err := os.ReadFile(f)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		// A secret store mounts only what it holds: no file, that callback stays off.
		slog.Warn("broadcast: callback secret file absent; its endpoint is off", "env", env)
		return ""
	case err != nil:
		fail(env + " cannot be read")
	}
	return strings.TrimSpace(string(b))
}

func seed(ctx context.Context, dsn string) int {
	pg, err := broadcast.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "broadcast seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&broadcast.Service{Store: pg}).Seed(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "broadcast seed:", err)
		return 1
	}
	fmt.Printf("broadcast seed: %d object(s) added\n", n)
	return 0
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("broadcast", "err", err)
		os.Exit(1)
	}
}
