package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/fdsnws"
	"github.com/openkaldera/kaldera/platform/internal/federate"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

func inventoryCmd(args []string) int {
	fs := flag.NewFlagSet("inventory", flag.ExitOnError)
	registry := fs.String("registry", "", "this region's registry, which keeps the regions' stations")
	remotesPath := fs.String("remotes", "", `regions to merge: {"<region>": {"url", "token"}} (the fdsnws remotes file)`)
	ca := fs.String("ca", "", "CA for the regions' TLS certificates")
	every := fs.Duration("every", 10*time.Minute, "how often to refresh")
	once := fs.Bool("once", false, "copy once and exit")
	_ = fs.Parse(args)
	if *registry == "" || *remotesPath == "" {
		fs.Usage()
		return 2
	}
	rem, err := fdsnws.LoadRemotes(*remotesPath, *ca)
	if err != nil {
		slog.Error("remotes", "err", err)
		return 1
	}
	token := os.Getenv("FEDERATE_REGISTRY_TOKEN")
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	for {
		if failed := copyOnce(ctx, *registry, token, rem); failed > 0 && *once {
			return 1
		}
		if *once {
			return 0
		}
		select {
		case <-ctx.Done():
			return 0
		case <-time.After(*every):
		}
	}
}

// copyOnce writes each reachable region's stations to the registry and returns how many regions failed.
func copyOnce(ctx context.Context, registry, token string, rem *fdsnws.HTTPRemotes) int {
	regions := make([]string, 0, len(rem.Regions))
	for region := range rem.Regions {
		regions = append(regions, region)
	}
	sort.Strings(regions)
	failed := 0
	for _, region := range regions {
		r := rem.Regions[region]
		fctx, cancel := context.WithTimeout(ctx, time.Minute)
		var inv *inventory.Inventory
		var err error
		if r.Format == "stationxml" {
			var warnings []string
			inv, warnings, err = federate.FetchStationXML(fctx, rem.Client, r.URL, r.Token)
			for _, w := range warnings {
				slog.Warn("partner StationXML", "region", region, "detail", w)
			}
		} else {
			inv, err = federate.FetchInventory(fctx, rem.Client, r.URL, r.Token)
		}
		cancel()
		if err != nil {
			slog.Warn("region inventory unreachable; the registry keeps its stations from the last copy", "region", region, "err", err)
			failed++
			continue
		}
		if err := putRegion(ctx, registry, token, region, inv); err != nil {
			slog.Error("region inventory not written to the registry", "region", region, "err", err)
			failed++
			continue
		}
		stations := 0
		for _, n := range inv.Networks {
			stations += len(n.Stations)
		}
		slog.Info("region inventory copied", "region", region, "stations", stations)
	}
	return failed
}

func putRegion(ctx context.Context, registry, token, region string, inv *inventory.Inventory) error {
	body, err := json.Marshal(map[string]any{"networks": inv.Networks})
	if err != nil {
		return err
	}
	u := strings.TrimRight(registry, "/") + "/v1/inventory/regions/" + url.PathEscape(region)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, u, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := (&http.Client{Timeout: time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return fmt.Errorf("registry: HTTP %d %s", resp.StatusCode, bytes.TrimSpace(b))
	}
	return nil
}
