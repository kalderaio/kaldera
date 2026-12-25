// Command gateway reads data servers on the office network (Scream!, SeedLink 3.1) and delivers their data to
// the platform.
//
//	gateway -config gateway.json
//
// The config file holds only what is local to the gateway: its ID, its sources (each server's id, kind and address),
// the data directory, the status address and the platform's ingest and device service URLs (see
// deploy/local/config/gw-dev-a.json). The stream mapping, a SeedLink source's stations, the canary and the link
// probes are in the registry and reach the gateway as its desired state from the device service, applied without a
// restart. Credentials never come from the file:
//
//	GATEWAY_TLS_CERT, GATEWAY_TLS_KEY  the device certificate and key; renewed files are picked up
//	GATEWAY_TLS_CA                     the region CA that signs the platform's server certificates
//	GATEWAY_TOKEN                      a bearer token, when there is no device certificate (development)
//	GATEWAY_SNMP_COMMUNITY             SNMP v2c community for the link probes' signal readings (optional)
package main

import (
	"context"
	"encoding/json"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/openkaldera/kaldera/edge/internal/gateway"
	"github.com/openkaldera/kaldera/shared/devicetls"
)

func main() {
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))
	path := flag.String("config", "gateway.json", "configuration file")
	flag.Parse()

	data, err := os.ReadFile(*path)
	must(err)
	var cfg gateway.Config
	must(json.Unmarshal(data, &cfg))
	if v := os.Getenv("GATEWAY_DATA_DIR"); v != "" {
		cfg.DataDir = v
	}
	if v := os.Getenv("GATEWAY_INGEST_URL"); v != "" {
		cfg.IngestURL = v // e.g. the mTLS listener, https://ingest.office:8443
	}
	if v := os.Getenv("GATEWAY_FLEET_URL"); v != "" {
		cfg.FleetURL = v
	}
	cfg.Token = os.Getenv("GATEWAY_TOKEN")
	cfg.SNMPCommunity = os.Getenv("GATEWAY_SNMP_COMMUNITY")
	if cert := os.Getenv("GATEWAY_TLS_CERT"); cert != "" {
		cfg.TLS, err = devicetls.ClientConfig(cert, os.Getenv("GATEWAY_TLS_KEY"), os.Getenv("GATEWAY_TLS_CA"))
		must(err)
		slog.Info("authenticating with the device certificate", "cert", cert)
	}
	if cfg.Token == "" && cfg.TLS == nil {
		slog.Error("set GATEWAY_TLS_CERT and GATEWAY_TLS_KEY (or GATEWAY_TOKEN in development)")
		os.Exit(2)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if err := gateway.Run(ctx, cfg); err != nil {
		slog.Error("gateway stopped", "err", err)
		os.Exit(1)
	}
	slog.Info("gateway stopped cleanly")
}

func must(err error) {
	if err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}
