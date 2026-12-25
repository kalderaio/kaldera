package federate

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/fdsnws"
	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// Region inventories. The national region merges every observatory region's stream registry into its own,
// so its ingest accepts federated records and its FDSN services list and route them. Each merged station carries its
// home region.

// FetchStationXML harvests a partner's FDSN station service (level=response) into an inventory.
func FetchStationXML(ctx context.Context, client *http.Client, baseURL, token string) (*inventory.Inventory, []string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/fdsnws/station/1/query?level=response", nil)
	if err != nil {
		return nil, nil, err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, nil, fmt.Errorf("station: %d %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	return fdsnws.ImportStationXML(resp.Body, baseURL)
}

// FetchInventory reads a region's own stations from its fdsnws (GET /v1/inventory).
func FetchInventory(ctx context.Context, client *http.Client, baseURL, token string) (*inventory.Inventory, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/v1/inventory", nil)
	if err != nil {
		return nil, err
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return nil, fmt.Errorf("inventory: %d %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	var inv inventory.Inventory
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<20)).Decode(&inv); err != nil {
		return nil, err
	}
	return &inv, nil
}

// Merge returns base plus every region's stations, each tagged with its home region. A region missing from fetched
// keeps the stations it had in previous (an unreachable region must not drop its streams). A station code that base
// itself owns is never replaced by a region's; such conflicts are returned as warnings.
func Merge(base *inventory.Inventory, fetched map[string]*inventory.Inventory, previous *inventory.Inventory, regions []string) (*inventory.Inventory, []string) {
	out := cloneInv(base)
	var warnings []string
	owned := map[string]bool{} // NET.STA owned by base
	for _, n := range out.Networks {
		for _, s := range n.Stations {
			if s.HomeRegion == "" {
				owned[n.Code+"."+s.Code] = true
			}
		}
	}
	sort.Strings(regions)
	for _, region := range regions {
		src := fetched[region]
		if src == nil {
			src = onlyRegion(previous, region) // keep what the last merge had
		}
		if src == nil {
			continue
		}
		for _, n := range src.Networks {
			dst := findNetwork(out, n)
			for _, s := range n.Stations {
				key := n.Code + "." + s.Code
				if owned[key] {
					warnings = append(warnings, fmt.Sprintf("%s claims %s, which this region owns; kept this region's", region, key))
					continue
				}
				s.HomeRegion = region
				replaced := false
				for i := range dst.Stations {
					if dst.Stations[i].Code == s.Code {
						if dst.Stations[i].HomeRegion != region {
							warnings = append(warnings, fmt.Sprintf("%s is claimed by %s and %s; kept %s", key, dst.Stations[i].HomeRegion, region, dst.Stations[i].HomeRegion))
						} else {
							dst.Stations[i], replaced = s, true
						}
						goto next
					}
				}
				if !replaced {
					dst.Stations = append(dst.Stations, s)
				}
			next:
			}
		}
	}
	for i := range out.Networks {
		sort.Slice(out.Networks[i].Stations, func(a, b int) bool { return out.Networks[i].Stations[a].Code < out.Networks[i].Stations[b].Code })
	}
	sort.Slice(out.Networks, func(a, b int) bool { return out.Networks[a].Code < out.Networks[b].Code })
	return out, warnings
}

func findNetwork(inv *inventory.Inventory, like inventory.Network) *inventory.Network {
	for i := range inv.Networks {
		if inv.Networks[i].Code == like.Code {
			return &inv.Networks[i]
		}
	}
	n := like
	n.Stations = nil
	inv.Networks = append(inv.Networks, n)
	return &inv.Networks[len(inv.Networks)-1]
}

func onlyRegion(inv *inventory.Inventory, region string) *inventory.Inventory {
	if inv == nil {
		return nil
	}
	out := &inventory.Inventory{}
	for _, n := range inv.Networks {
		nn := n
		nn.Stations = nil
		for _, s := range n.Stations {
			if s.HomeRegion == region {
				nn.Stations = append(nn.Stations, s)
			}
		}
		if len(nn.Stations) > 0 {
			out.Networks = append(out.Networks, nn)
		}
	}
	if len(out.Networks) == 0 {
		return nil
	}
	return out
}

func cloneInv(inv *inventory.Inventory) *inventory.Inventory {
	b, _ := json.Marshal(inv)
	var out inventory.Inventory
	_ = json.Unmarshal(b, &out)
	return &out
}

// Changed reports whether two inventories differ.
func Changed(a, b *inventory.Inventory) bool {
	if a == nil || b == nil {
		return a != b
	}
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	return !bytes.Equal(x, y)
}
