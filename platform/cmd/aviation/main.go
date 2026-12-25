// Command aviation serves Volcano Observatory Notices for Aviation: drafts, approval, numbering, the text exactly as
// sent, delivery, colour-code state, plume observations, recipients and settings.
//
//	aviation                    serve
//	aviation migrate up|status|check
//	aviation seed               write sample notices for the registry's first volcano (idempotent)
//
//	AVIATION_ADDR               default :8117
//	AVIATION_DATABASE_URL       required in production; without it, everything is kept in memory
//	AVIATION_MIGRATE            auto (default) or check
//	AVIATION_BROADCAST_URL      the Broadcast service, which sends the email
//	AVIATION_REGISTRY_URL       the registry, read by seed for the sample volcano
//	AVIATION_TOKEN              the service's own token (service:aviation), or AVIATION_TOKEN_FILE, read on every use
//	TOKENS_FILE, SIGNING_PUBLIC_KEYS_FILE, AUTH_REVOCATIONS_URL
//	AUTHZ_URL, AUTHZ_STORE, AUTHZ_TOKEN_FILE, AUTHZ_APPS_URL, AUTHZ_APPS_TOKEN_FILE
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/aviation"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("aviation")
	ctx := context.Background()
	dsn := os.Getenv("AVIATION_DATABASE_URL")
	if len(os.Args) > 1 {
		switch {
		case os.Args[1] == "migrate" && len(os.Args) == 3 && dsn != "":
			os.Exit(aviation.MigrateCommand(ctx, dsn, os.Args[2], os.Stdout))
		case os.Args[1] == "seed" && len(os.Args) == 2 && dsn != "":
			os.Exit(seed(ctx, dsn))
		}
		fmt.Fprintln(os.Stderr, "usage: AVIATION_DATABASE_URL=... aviation [migrate up|status|check | seed]")
		os.Exit(2)
	}
	prod := server.Production()
	if prod && dsn == "" {
		fail("AVIATION_DATABASE_URL is required in production")
	}
	if prod && os.Getenv("AVIATION_BROADCAST_URL") == "" {
		fail("AVIATION_BROADCAST_URL is required in production: notices are emailed through Broadcast")
	}
	must(server.RefuseDevSecret("AVIATION_DATABASE_URL", dsn))
	authStore, err := auth.FromEnv()
	must(err)
	az, err := authz.FromEnv()
	must(err)

	svc := &aviation.Service{Auth: authStore, Authz: az}
	ready := []server.Check{{Name: "authz", Func: az.Ready}}
	if dsn != "" {
		pg, err := aviation.OpenPG(ctx, dsn, os.Getenv("AVIATION_MIGRATE"))
		must(err)
		svc.Store = pg
		ready = append(ready, server.Check{Name: "postgres", Func: pg.Ping})
	} else {
		slog.Warn("aviation: no AVIATION_DATABASE_URL; notices are kept in memory and lost on restart")
		svc.Store = aviation.NewMemoryStore()
	}
	if u := os.Getenv("AVIATION_BROADCAST_URL"); u != "" {
		svc.Broadcast = &aviation.HTTPBroadcast{URL: u, Token: os.Getenv("AVIATION_TOKEN"), TokenFile: os.Getenv("AVIATION_TOKEN_FILE")}
	} else {
		slog.Warn("aviation: no AVIATION_BROADCAST_URL; email deliveries fail until it is set")
	}

	mux := http.NewServeMux()
	svc.Routes(mux)
	must(server.RunWith(server.Options{Name: "aviation", Addr: server.Addr("AVIATION_ADDR", ":8117"), Ready: ready}, mux))
}

func seed(ctx context.Context, dsn string) int {
	v, err := firstVolcano(ctx)
	if err != nil {
		fmt.Fprintln(os.Stderr, "aviation seed: no sample volcano, only settings and recipients:", err)
	}
	pg, err := aviation.OpenPG(ctx, dsn, "auto")
	if err != nil {
		fmt.Fprintln(os.Stderr, "aviation seed:", err)
		return 1
	}
	defer pg.Close()
	n, err := (&aviation.Service{Store: pg}).Seed(ctx, v)
	if err != nil {
		fmt.Fprintln(os.Stderr, "aviation seed:", err)
		return 1
	}
	fmt.Printf("aviation seed: %d object(s) added\n", n)
	return 0
}

// firstVolcano reads the registry's first volcano, which the sample notices are written for.
func firstVolcano(ctx context.Context) (aviation.SeedVolcano, error) {
	u := os.Getenv("AVIATION_REGISTRY_URL")
	if u == "" {
		return aviation.SeedVolcano{}, errors.New("AVIATION_REGISTRY_URL is not set")
	}
	tok := os.Getenv("AVIATION_TOKEN")
	if f := os.Getenv("AVIATION_TOKEN_FILE"); f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			return aviation.SeedVolcano{}, err
		}
		tok = strings.TrimSpace(string(b))
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(u, "/")+"/v1/network", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return aviation.SeedVolcano{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return aviation.SeedVolcano{}, fmt.Errorf("registry: %s", res.Status)
	}
	var doc struct {
		Volcanoes []struct {
			ID          string `json:"id"`
			DisplayName string `json:"display_name"`
			GVPNumber   string `json:"gvp_number"`
			Country     string `json:"country"`
			Placement   *struct {
				Lat        float64 `json:"lat"`
				Lon        float64 `json:"lon"`
				ElevationM float64 `json:"elevation_m"`
			} `json:"placement"`
		} `json:"volcanoes"`
	}
	if err := json.NewDecoder(res.Body).Decode(&doc); err != nil {
		return aviation.SeedVolcano{}, err
	}
	for _, v := range doc.Volcanoes {
		if v.Placement == nil {
			continue
		}
		return aviation.SeedVolcano{ID: v.ID, Name: strings.ToUpper(v.DisplayName), Number: v.GVPNumber, Area: strings.ToUpper(v.Country),
			Lat: v.Placement.Lat, Lon: v.Placement.Lon, ElevationM: v.Placement.ElevationM}, nil
	}
	return aviation.SeedVolcano{}, errors.New("the registry has no placed volcano")
}

func fail(msg string) {
	slog.Error(msg)
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		slog.Error("aviation", "err", err)
		os.Exit(1)
	}
}
