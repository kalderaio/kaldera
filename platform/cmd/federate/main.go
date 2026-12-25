// Command federate pulls realtime waveforms from one observatory region's SeedLink 4 server into this region's
// ingest. The national region runs one instance per observatory region.
//
// Environment:
//
//	FEDERATE_REGION       source region, e.g. id-obs1 (the producer is federation-<region>)
//	FEDERATE_SOURCE       host:port of the region's SeedLink, normally its TLS listener on 18500
//	FEDERATE_TLS_CA       CA certificate that signed the source's TLS certificate (empty: plaintext, development only)
//	FEDERATE_SERVER_NAME  expected name in the source's certificate (default: host of FEDERATE_SOURCE)
//	FEDERATE_STATIONS     comma-separated NET_STA patterns, e.g. XX_*,YY_*
//	FEDERATE_SELECT       comma-separated LOC_B_S_SS patterns (empty: every stream); federation level "realtime"
//	FEDERATE_FROM_ALL     true: on first start, take everything the source still holds
//	INGEST_URL            this region's ingest, default http://localhost:8081
//	FEDERATE_TOKEN        token for this region's ingest, of service:federation-<region>, a writer of the streams
//	FEDERATE_SOURCE_TOKEN token for the source region's SeedLink (AUTH JWT), of a principal that reads the streams
//	FEDERATE_STATE        default .state/federate-<region>.json
//	FEDERATE_HTTP         health and stats, default :8097
//
// "federate inventory" instead keeps the national region's copy of every remote region's stations (GET /v1/inventory
// on their fdsnws) in its registry, one document per region; the registry merges them under its own networks, and
// ingest and fdsnws follow the result. A region that cannot be reached keeps its last copy.
//
//	federate inventory -registry URL -remotes remotes.json [-ca ca.pem] [-every 10m] [-once]
//	(the registry token, with registry.inventory.update, is FEDERATE_REGISTRY_TOKEN)
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/openkaldera/kaldera/platform/internal/federate"
	"github.com/openkaldera/kaldera/platform/internal/server"
)

func main() {
	server.SetupLogging("federate")
	if len(os.Args) > 1 && os.Args[1] == "inventory" {
		os.Exit(inventoryCmd(os.Args[2:]))
	}
	region := os.Getenv("FEDERATE_REGION")
	source := os.Getenv("FEDERATE_SOURCE")
	cfg := federate.Config{
		Region:      region,
		Addr:        source,
		Stations:    split(os.Getenv("FEDERATE_STATIONS")),
		Selects:     split(os.Getenv("FEDERATE_SELECT")),
		FromAll:     os.Getenv("FEDERATE_FROM_ALL") == "true",
		IngestURL:   server.Addr("INGEST_URL", "http://localhost:8081"),
		Token:       os.Getenv("FEDERATE_TOKEN"),
		SourceToken: os.Getenv("FEDERATE_SOURCE_TOKEN"),
		StateFile:   server.Addr("FEDERATE_STATE", ".state/federate-"+region+".json"),
	}
	if ca := os.Getenv("FEDERATE_TLS_CA"); ca != "" {
		pem, err := os.ReadFile(ca)
		must(err)
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			slog.Error("no certificates in FEDERATE_TLS_CA", "file", ca)
			os.Exit(2)
		}
		name := os.Getenv("FEDERATE_SERVER_NAME")
		if name == "" {
			name, _, _ = net.SplitHostPort(source)
		}
		cfg.TLS = &tls.Config{RootCAs: pool, ServerName: name, MinVersion: tls.VersionTLS12}
	} else if server.Production() {
		slog.Error("FEDERATE_TLS_CA is required with KALDERA_ENV=production: regions talk over TLS")
		os.Exit(2)
	}
	must(server.RefuseDevSecret("FEDERATE_TOKEN", cfg.Token))
	p, err := federate.New(cfg)
	must(err)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		if err := p.Run(ctx); err != nil {
			slog.Error("federate", "err", err)
		}
	}()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stats", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"region": region, "source": source, "stats": p.Stats(), "last_seq": p.LastSeq()})
	})
	must(server.RunWith(server.Options{Name: "federate", Addr: server.Addr("FEDERATE_HTTP", ":8097"), Stop: ctx}, mux))
}

func split(v string) []string {
	var out []string
	for _, s := range strings.Split(v, ",") {
		if s = strings.TrimSpace(s); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
