// Command inventory imports into and reads from the registry's stream inventory.
//
//	inventory import -format seiscomp|stationxml|json|export -in FILE [-apply]   show what the file changes, network by
//	                                                       network and epoch by epoch; -apply writes it
//	inventory export -out inventory-export.json             every network, to keep in Git or carry to another site
//	inventory list
//	inventory scream-map -out scream-map.json
//	inventory stationxml -level response -out station.xml
//
// The registry is INVENTORY_REGISTRY_URL (default http://localhost:8082, or -registry), with INVENTORY_REGISTRY_TOKEN
// (or -token): reading needs registry.inventory.read, importing registry.inventory.update. list, scream-map and
// stationxml read a local file instead with -inventory FILE.
//
// scream-map writes a mapping template for a gateway's Scream! source: one entry per waveform stream, with the digitiser
// system and stream IDs left empty. The gateway's discovery report lists the IDs it sees, which fills the template;
// the filled file is the body of the registry's PUT /v1/gateways/{id}/sources/{source}.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/fdsnws"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	fs := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
	in := fs.String("in", "", "input file")
	out := fs.String("out", "", "output file")
	format := fs.String("format", "", "import format: seiscomp, stationxml, json or export")
	apply := fs.Bool("apply", false, "write the import (without it, only show what would change)")
	invPath := fs.String("inventory", "", "read this inventory JSON file instead of the registry")
	registry := fs.String("registry", envOr("INVENTORY_REGISTRY_URL", "http://localhost:8082"), "registry URL")
	token := fs.String("token", os.Getenv("INVENTORY_REGISTRY_TOKEN"), "registry token")
	level := fs.String("level", "response", "StationXML level: network, station, channel or response")
	_ = fs.Parse(os.Args[2:])
	reg := &client{base: strings.TrimRight(*registry, "/"), token: *token}
	load := func() *inventory.Inventory {
		if *invPath != "" {
			inv, err := inventory.Load(*invPath)
			must(err)
			return inv
		}
		inv, err := (&inventory.Client{URL: reg.base, Token: reg.token}).Fetch(context.Background())
		must(err)
		return inv
	}

	switch os.Args[1] {
	case "import":
		data, err := os.ReadFile(*in)
		must(err)
		q := url.Values{"format": {*format}, "name": {filepath.Base(*in)}}
		if !*apply {
			q.Set("dry_run", "true")
		}
		var res importResult
		must(reg.do(http.MethodPost, "/v1/inventory/import?"+q.Encode(), data, &res))
		res.print(os.Stdout)
		if !res.Applied && !*apply {
			fmt.Println("dry run: nothing written; run again with -apply to write it")
		}
	case "export":
		var raw json.RawMessage
		must(reg.do(http.MethodGet, "/v1/inventory/export", nil, &raw))
		var buf bytes.Buffer
		must(json.Indent(&buf, raw, "", "  "))
		buf.WriteByte('\n')
		must(os.WriteFile(*out, buf.Bytes(), 0o644))
		fmt.Printf("wrote the registry's inventory to %s\n", *out)
	case "list":
		inv := load()
		for _, net := range inv.Networks {
			for _, s := range net.Stations {
				for _, st := range s.Streams {
					fmt.Printf("%-28s %-8s %6g Hz  %s\n", st.SID, st.Kind, st.SampleRate, st.Sensor)
				}
			}
		}
	case "scream-map":
		inv := load()
		type entry struct {
			SystemID string `json:"system_id"`
			StreamID string `json:"stream_id"`
			SID      string `json:"sid"`
		}
		m := struct {
			Kind    string  `json:"kind"`
			Streams []entry `json:"streams"`
		}{Kind: "scream"}
		seen := map[string]bool{}
		for _, net := range inv.Networks {
			for _, s := range net.Stations {
				for _, st := range s.Streams {
					if st.Kind != inventory.KindWaveform || seen[st.SID] {
						continue
					}
					seen[st.SID] = true
					m.Streams = append(m.Streams, entry{SID: st.SID})
				}
			}
		}
		data, _ := json.MarshalIndent(m, "", "  ")
		must(os.WriteFile(*out, append(data, '\n'), 0o644))
		fmt.Printf("wrote %d mapping entries to %s\n", len(m.Streams), *out)
	case "stationxml":
		inv := load()
		req, err := fdsnws.ParseGET("station", url.Values{"level": {*level}}, time.Now())
		must(err)
		doc, err := fdsnws.StationXML(fdsnws.Select(inv, req.Selections, func(inventory.Station, inventory.Stream) bool { return true }), req.Level, inv.Source, time.Now())
		must(err)
		must(os.WriteFile(*out, doc, 0o644))
		fmt.Printf("wrote StationXML (%s level) to %s\n", req.Level, *out)
	default:
		usage()
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: inventory import|export|list|scream-map|stationxml [flags]")
	os.Exit(2)
}

func must(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "inventory:", err)
		os.Exit(1)
	}
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

type client struct{ base, token string }

func (c *client) do(method, path string, body []byte, v any) error {
	req, err := http.NewRequest(method, c.base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := (&http.Client{Timeout: 5 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(b, &e)
		return fmt.Errorf("%s %s: HTTP %d %s", method, path, resp.StatusCode, e.Error)
	}
	return json.Unmarshal(b, v)
}

type importResult struct {
	Applied  bool     `json:"applied"`
	Warnings []string `json:"warnings"`
	Networks []struct {
		Code     string `json:"code"`
		Status   string `json:"status"`
		Stations []struct {
			Code   string   `json:"code"`
			Status string   `json:"status"`
			Fields []string `json:"fields"`
		} `json:"stations"`
		Epochs []struct {
			SID    string     `json:"sid"`
			Start  *time.Time `json:"start"`
			Status string     `json:"status"`
			Fields []string   `json:"fields"`
		} `json:"epochs"`
	} `json:"networks"`
}

func (r importResult) print(w io.Writer) {
	sign := map[string]string{"added": "+", "removed": "-", "changed": "~"}
	for _, n := range r.Networks {
		fmt.Fprintf(w, "network %s: %s\n", n.Code, n.Status)
		for _, s := range n.Stations {
			fmt.Fprintf(w, "  %s station %s %s\n", sign[s.Status], s.Code, strings.Join(s.Fields, ","))
		}
		for _, e := range n.Epochs {
			start := "-"
			if e.Start != nil {
				start = e.Start.UTC().Format(time.RFC3339)
			}
			fmt.Fprintf(w, "  %s %-28s from %s %s\n", sign[e.Status], e.SID, start, strings.Join(e.Fields, ","))
		}
	}
	for _, x := range r.Warnings {
		fmt.Fprintln(w, "warning:", x)
	}
}
