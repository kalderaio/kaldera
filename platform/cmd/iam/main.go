// Command iam manages users, groups, role bindings and the signed tokens every service trusts.
//
//	iam                     serve
//	iam migrate up          apply pending migrations and exit (the Kubernetes migration Job)
//	iam migrate status      print applied and pending migrations
//	iam migrate check       exit 1 if migrations are pending or an applied one changed
//	iam authz bootstrap     create the OpenFGA store and write the authorization model, if missing (idempotent)
//	iam authz seed FILE     write the relationships listed in FILE (YAML: tuples: [{user, relation, object}]), idempotent
//	iam authz check PRINCIPAL PERMISSION RESOURCE
//	                        print whether PRINCIPAL holds PERMISSION on RESOURCE (a full name)
//	iam audit check         check the audit trail's seals now; exit 1 if it was changed outside IAM
//	iam audit accept REASON note that what the check finds was looked into; later checks report only what is new
//	iam keys generate PRIVATE PUBLIC
//	                        write a new Ed25519 signing key to PRIVATE (PEM) and add its public key to the JWKS
//	                        file PUBLIC, creating it if missing
//
// Environment:
//
//	IAM_ADDR              default :8091
//	IAM_DATABASE_URL      required, e.g. postgres://iam:iam-dev@localhost:15432/iam?sslmode=disable
//	IAM_SIGNING_PRIVATE_KEY_FILE  required to serve; the Ed25519 key IAM signs tokens with (PEM or raw seed)
//	SIGNING_PUBLIC_KEYS_FILE      optional; the JWKS file services read: other keys IAM accepts and publishes at
//	                              GET /v1/keys (the next key before a rotation, the previous one after)
//	IAM_MIGRATE           auto (default): apply pending migrations at start; check: refuse to start while pending
//	IAM_BOOTSTRAP_EMAIL     email of the first administrator, created when no users exist
//	IAM_BOOTSTRAP_PASSWORD  its password (min 12 characters)
//	IAM_TRUST_PROXY       true to take the client address from X-Forwarded-For (behind the gateway only)
//	IAM_MFA_KEY_FILE      required to serve; 32 bytes (raw, hex or base64) sealing TOTP secrets and keying the
//	                      recovery-code hashes
//	IAM_WEBAUTHN_RP_ID    the console's hostname, for passkeys; without it only authenticator apps are offered
//	IAM_WEBAUTHN_ORIGINS  comma-separated https origins of the console, e.g. https://console.example.org
//	IAM_WEBAUTHN_RP_NAME  the name passkey prompts show; default the RP ID
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE  OpenFGA (see internal/authz); required
//
// See internal/server for LOG_FORMAT, LOG_LEVEL, SHUTDOWN_* and KALDERA_ENV.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/iam"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("iam")
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()

	if len(os.Args) > 1 && os.Args[1] == "authz" {
		az, err := authz.FromEnv()
		must(err)
		os.Exit(authzCmd(ctx, az, os.Args[2:]))
	}

	if len(os.Args) > 1 && os.Args[1] == "keys" {
		os.Exit(keysCmd(os.Args[2:]))
	}

	dsn := os.Getenv("IAM_DATABASE_URL")
	if dsn == "" {
		slog.Error("IAM_DATABASE_URL is required")
		os.Exit(2)
	}
	must(server.RefuseDevSecret("IAM_DATABASE_URL", dsn))

	var az *authz.Authorizer
	var keys iam.Keys
	var err error
	if len(os.Args) == 1 {
		az, err = authz.FromEnv()
		must(err)
		keys, err = loadKeys()
		must(err)
	}
	svc, err := iam.New(ctx, dsn, keys, az)
	must(err)
	defer svc.Close()
	auditMode := len(os.Args) > 1 && os.Args[1] == "audit"
	if len(os.Args) == 1 || auditMode {
		must(configureMFA(svc))
	}
	if auditMode {
		os.Exit(auditCmd(ctx, svc, os.Args[2:]))
	}

	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 {
			fmt.Fprintln(os.Stderr, "usage: iam [migrate up|status|check | audit check|accept REASON | authz bootstrap|seed FILE|check P PERM RES | keys generate PRIVATE PUBLIC]")
			os.Exit(2)
		}
		os.Exit(migrateCmd(ctx, svc, os.Args[2]))
	}

	switch mode := server.Addr("IAM_MIGRATE", "auto"); mode {
	case "auto":
		_, err := svc.Migrate(ctx)
		must(err)
	case "check":
		must(svc.CheckSchema(ctx))
	default:
		slog.Error("IAM_MIGRATE must be auto or check", "value", mode)
		os.Exit(2)
	}

	if pw := os.Getenv("IAM_BOOTSTRAP_PASSWORD"); pw != "" {
		must(server.RefuseDevSecret("IAM_BOOTSTRAP_PASSWORD", pw))
		email := os.Getenv("IAM_BOOTSTRAP_EMAIL")
		if email == "" {
			slog.Error("IAM_BOOTSTRAP_EMAIL is required with IAM_BOOTSTRAP_PASSWORD")
			os.Exit(2)
		}
		created, err := svc.Bootstrap(ctx, email, pw)
		must(err)
		if created {
			slog.Info("created bootstrap administrator", "email", email)
		}
	}
	if err := svc.ReconcileApps(ctx); err != nil {
		slog.Warn("first-party apps not placed in the platform; the next start retries", "err", err)
	}
	cancel()

	notices, stopNotices := context.WithCancel(context.Background())
	defer stopNotices()
	go svc.WarnExpiring(notices, 24*time.Hour)
	go svc.WatchAudit(notices)

	must(server.RunWith(server.Options{
		Name:  "iam",
		Addr:  server.Addr("IAM_ADDR", ":8091"),
		Ready: []server.Check{{Name: "database", Func: svc.Ping}, {Name: "authz", Func: az.Ready}},
	}, svc.Handler()))
}

func migrateCmd(ctx context.Context, svc *iam.Service, action string) int {
	switch action {
	case "up":
		applied, err := svc.Migrate(ctx)
		if err != nil {
			slog.Error("migrate up failed", "err", err)
			return 1
		}
		fmt.Printf("applied %d migration(s): %v\n", len(applied), applied)
		return 0
	case "status":
		st, err := svc.MigrationStatus(ctx)
		if err != nil {
			slog.Error("migrate status failed", "err", err)
			return 1
		}
		fmt.Printf("current version: %04d\n", st.Current)
		for _, m := range st.Pending {
			fmt.Printf("pending: %04d_%s\n", m.Version, m.Name)
		}
		for _, a := range st.Ahead {
			fmt.Printf("ahead (unknown to this binary): %04d_%s\n", a.Version, a.Name)
		}
		for _, d := range st.Drift {
			fmt.Printf("CHANGED after it was applied: %s\n", d)
		}
		if len(st.Drift) > 0 {
			return 1
		}
		return 0
	case "check":
		if err := svc.CheckSchema(ctx); err != nil {
			slog.Error("schema check failed", "err", err)
			return 1
		}
		fmt.Println("schema up to date")
		return 0
	}
	fmt.Fprintln(os.Stderr, "usage: iam migrate up|status|check")
	return 2
}

func auditCmd(ctx context.Context, svc *iam.Service, args []string) int {
	switch {
	case len(args) == 1 && args[0] == "check":
		r, err := svc.CheckAudit(ctx)
		if err != nil {
			slog.Error("audit check failed", "err", err)
			return 1
		}
		fmt.Printf("%s: %d entries, newest %d, seal %s, accepted problems %d\n", r.Status, r.Entries, r.Seq, r.Seal, r.Accepted)
		for _, p := range r.Problems {
			at := ""
			if p.At != nil {
				at = " at " + p.At.UTC().Format(time.RFC3339)
			}
			fmt.Printf("%s: entry %d%s\n", p.Kind, p.Seq, at)
		}
		if r.Status != "intact" {
			return 1
		}
		return 0
	case len(args) == 2 && args[0] == "accept":
		if err := svc.AcceptAudit(ctx, args[1]); err != nil {
			slog.Error("audit accept failed", "err", err)
			return 1
		}
		fmt.Println("accepted")
		return 0
	}
	fmt.Fprintln(os.Stderr, "usage: iam audit check|accept REASON")
	return 2
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func configureMFA(svc *iam.Service) error {
	f := os.Getenv("IAM_MFA_KEY_FILE")
	if f == "" {
		return errors.New("IAM_MFA_KEY_FILE is required")
	}
	key, err := os.ReadFile(f)
	if err != nil {
		return fmt.Errorf("read the MFA key: %w", err)
	}
	var origins []string
	for _, o := range strings.Split(os.Getenv("IAM_WEBAUTHN_ORIGINS"), ",") {
		if o = strings.TrimSpace(o); o != "" {
			origins = append(origins, o)
		}
	}
	rpID := os.Getenv("IAM_WEBAUTHN_RP_ID")
	if rpID == "" {
		slog.Warn("IAM_WEBAUTHN_RP_ID is not set: passkeys are unavailable, authenticator apps remain")
	}
	return svc.ConfigureMFA(iam.MFAConfig{Key: key, RPID: rpID, RPName: os.Getenv("IAM_WEBAUTHN_RP_NAME"), Origins: origins})
}
