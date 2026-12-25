// Command access grants short-lived SSH certificates signed by OpenBao. "access migrate up|status|check".
//
//	ACCESS_ADDR                   default :8108
//	ACCESS_DATABASE_URL           required in production; without it, ACCESS_DATA_DIR/grants.json
//	ACCESS_MIGRATE                auto (default) or check
//	ACCESS_DATA_DIR               default .state/access
//	ACCESS_OPENBAO_URL            required, e.g. https://openbao.openbao.svc:8200
//	ACCESS_OPENBAO_CACERT         PEM file of the CA that signed OpenBao's TLS certificate
//	ACCESS_OPENBAO_ROLE_ID(_FILE), ACCESS_OPENBAO_SECRET_ID(_FILE)   the AppRole
//	ACCESS_OPENBAO_APPROLE_MOUNT  default approle
//	ACCESS_OPENBAO_TOKEN(_FILE)   development only: a token instead of the AppRole
//	ACCESS_OPENBAO_TIMEOUT        default 10s
//	ACCESS_SSH_MOUNT              default ssh-client-signer
//	ACCESS_SSH_ROLE               default platform-admin
//	ACCESS_HOST_MOUNT             default ssh-host-signer
//	ACCESS_STATION_ROLE           default station-admin
//	ACCESS_TARGETS_FILE           JSON array of {id, label, hosts, domains, note}; without it, platform-servers alone
//	ACCESS_PLATFORM_HOSTS         comma-separated host names of platform-servers, when there is no targets file
//	ACCESS_PLATFORM_DOMAINS       comma-separated domains the host CA is trusted for (*.<domain>), likewise
//	ACCESS_FRESH_SESSION          default 15m: how recent a sign-in must be to be granted a certificate
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE
//
// Station sessions, on when ACCESS_HEADSCALE_URL is set:
//
//	ACCESS_HEADSCALE_URL          Headscale's API, e.g. https://headscale.headscale.svc:8443
//	ACCESS_HEADSCALE_API_KEY(_FILE)  a Headscale API key
//	ACCESS_HEADSCALE_LOGIN_SERVER the address stations join at; default ACCESS_HEADSCALE_URL
//	ACCESS_HEADSCALE_CACERT       PEM file of the CA that signed Headscale's TLS certificate
//	ACCESS_HEADSCALE_BASE_DOMAIN  the private network's DNS domain, named in the known_hosts line
//	ACCESS_DEVICE_URL             the device service, e.g. http://device.kaldera.svc:8084
//	ACCESS_DEVICE_TOKEN(_FILE)    the access service's own token (service:access), which may read station status and
//	                              set desired states
//	ACCESS_DEV_MAX_STATION_SESSION development only: cut every station session to at most this long (e.g. 40s)
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/access"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("access")
	ctx := context.Background()
	dsn := os.Getenv("ACCESS_DATABASE_URL")
	if len(os.Args) > 1 {
		if os.Args[1] != "migrate" || len(os.Args) != 3 || dsn == "" {
			fmt.Fprintln(os.Stderr, "usage: ACCESS_DATABASE_URL=... access [migrate up|status|check]")
			os.Exit(2)
		}
		os.Exit(access.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("ACCESS_DATABASE_URL is required in production")
	}
	bao, err := baoFromEnv(prod)
	must(err)
	targets, err := access.LoadTargets(os.Getenv("ACCESS_TARGETS_FILE"), os.Getenv("ACCESS_PLATFORM_HOSTS"),
		os.Getenv("ACCESS_PLATFORM_DOMAINS"))
	must(err)
	fresh := access.DefaultFreshFor
	if v := os.Getenv("ACCESS_FRESH_SESSION"); v != "" {
		if fresh, err = time.ParseDuration(v); err != nil || fresh < time.Minute || fresh > time.Hour {
			fail("ACCESS_FRESH_SESSION must be a duration from 1m to 1h")
		}
	}
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	var store access.Store
	var sessions access.SessionStore
	ready := []server.Check{{Name: "openbao", Func: bao.Ping}, {Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := access.OpenPG(ctx, dsn, os.Getenv("ACCESS_MIGRATE"))
		must(err)
		store, sessions = pg, pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		dir := server.Addr("ACCESS_DATA_DIR", ".state/access")
		store = &access.FileStore{Path: filepath.Join(dir, "grants.json")}
		sessions = &access.FileSessionStore{Path: filepath.Join(dir, "sessions.json")}
	}
	stations, err := stationsFromEnv(prod, sessions)
	must(err)
	svc := &access.Service{Store: store, Bao: bao, Auth: authStore, Authz: az, Targets: targets, Stations: stations, FreshFor: fresh,
		AllowStaticTokens: !prod}
	go reconcile(ctx, svc.Reconcile)
	if stations != nil {
		go svc.RunSweeper(ctx, 10*time.Second)
	} else {
		slog.Info("access: station sessions off (ACCESS_HEADSCALE_URL not set)")
	}
	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "access", Addr: server.Addr("ACCESS_ADDR", ":8108"), Ready: ready}, mux))
}

func baoFromEnv(prod bool) (*access.Bao, error) {
	u := os.Getenv("ACCESS_OPENBAO_URL")
	if u == "" {
		return nil, errors.New("ACCESS_OPENBAO_URL is required")
	}
	timeout := 10 * time.Second
	if v := os.Getenv("ACCESS_OPENBAO_TIMEOUT"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return nil, errors.New("ACCESS_OPENBAO_TIMEOUT must be a positive duration")
		}
		timeout = d
	}
	tr, err := transport("ACCESS_OPENBAO_CACERT")
	if err != nil {
		return nil, err
	}
	b := &access.Bao{
		URL:          u,
		SSHMount:     server.Addr("ACCESS_SSH_MOUNT", "ssh-client-signer"),
		SSHRole:      server.Addr("ACCESS_SSH_ROLE", "platform-admin"),
		StationRole:  server.Addr("ACCESS_STATION_ROLE", "station-admin"),
		HostMount:    server.Addr("ACCESS_HOST_MOUNT", "ssh-host-signer"),
		AppRoleMount: server.Addr("ACCESS_OPENBAO_APPROLE_MOUNT", "approle"),
		HTTP:         &http.Client{Timeout: timeout, Transport: tr},
	}
	if b.Token, err = secret("ACCESS_OPENBAO_TOKEN"); err != nil {
		return nil, err
	}
	if b.RoleID, err = secret("ACCESS_OPENBAO_ROLE_ID"); err != nil {
		return nil, err
	}
	if b.SecretID, err = secret("ACCESS_OPENBAO_SECRET_ID"); err != nil {
		return nil, err
	}
	switch {
	case prod && b.Token != "":
		return nil, errors.New("ACCESS_OPENBAO_TOKEN is for development; production signs with the AppRole")
	case b.Token == "" && (b.RoleID == "" || b.SecretID == ""):
		return nil, errors.New("set ACCESS_OPENBAO_ROLE_ID and ACCESS_OPENBAO_SECRET_ID (or, in development, ACCESS_OPENBAO_TOKEN)")
	}
	return b, server.RefuseDevSecret("ACCESS_OPENBAO_SECRET_ID", b.SecretID)
}

func stationsFromEnv(prod bool, sessions access.SessionStore) (*access.StationSessions, error) {
	hsURL := os.Getenv("ACCESS_HEADSCALE_URL")
	if hsURL == "" {
		return nil, nil
	}
	apiKey, err := secret("ACCESS_HEADSCALE_API_KEY")
	if err != nil {
		return nil, err
	}
	deviceToken, err := secret("ACCESS_DEVICE_TOKEN")
	if err != nil {
		return nil, err
	}
	deviceURL := os.Getenv("ACCESS_DEVICE_URL")
	if apiKey == "" || deviceURL == "" || deviceToken == "" {
		return nil, errors.New("station sessions need ACCESS_HEADSCALE_API_KEY, ACCESS_DEVICE_URL and ACCESS_DEVICE_TOKEN with ACCESS_HEADSCALE_URL")
	}
	if err := server.RefuseDevSecret("ACCESS_DEVICE_TOKEN", deviceToken); err != nil {
		return nil, err
	}
	tr, err := transport("ACCESS_HEADSCALE_CACERT")
	if err != nil {
		return nil, err
	}
	st := &access.StationSessions{
		Store:      sessions,
		Device:     &access.DeviceClient{URL: deviceURL, Token: deviceToken, HTTP: &http.Client{Timeout: 15 * time.Second}},
		Headscale:  &access.Headscale{URL: hsURL, APIKey: apiKey, LoginServer: os.Getenv("ACCESS_HEADSCALE_LOGIN_SERVER"), HTTP: &http.Client{Timeout: 15 * time.Second, Transport: tr}},
		BaseDomain: os.Getenv("ACCESS_HEADSCALE_BASE_DOMAIN"),
	}
	if v := os.Getenv("ACCESS_DEV_MAX_STATION_SESSION"); v != "" {
		if prod {
			return nil, errors.New("ACCESS_DEV_MAX_STATION_SESSION is for development and tests only")
		}
		if st.MaxSession, err = time.ParseDuration(v); err != nil || st.MaxSession < 10*time.Second {
			return nil, errors.New("ACCESS_DEV_MAX_STATION_SESSION must be a duration of at least 10s")
		}
	}
	return st, nil
}

// transport trusts only the CA in the PEM file named by caEnv, when it is set.
func transport(caEnv string) (*http.Transport, error) {
	tr := http.DefaultTransport.(*http.Transport).Clone()
	ca := os.Getenv(caEnv)
	if ca == "" {
		return tr, nil
	}
	pem, err := os.ReadFile(ca)
	if err != nil {
		return nil, err
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(pem) {
		return nil, fmt.Errorf("%s: no certificate in %s", caEnv, ca)
	}
	tr.TLSClientConfig = &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}
	return tr, nil
}

// secret reads NAME, or the file named by NAME_FILE.
func secret(name string) (string, error) {
	if v := os.Getenv(name); v != "" {
		return v, nil
	}
	p := os.Getenv(name + "_FILE")
	if p == "" {
		return "", nil
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return "", fmt.Errorf("%s_FILE: %w", name, err)
	}
	return strings.TrimSpace(string(b)), nil
}

// reconcile retries until the relationships are written, so the service can start before OpenFGA does.
func reconcile(ctx context.Context, fn func(context.Context) error) {
	for {
		err := fn(ctx)
		if err == nil {
			slog.Info("access: relationships reconciled")
			return
		}
		slog.Warn("access: relationships not reconciled; retrying", "err", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(15 * time.Second):
		}
	}
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("access", "err", err)
		os.Exit(1)
	}
}
