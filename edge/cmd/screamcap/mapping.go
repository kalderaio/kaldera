package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"sort"
	"strings"
	"time"
)

// invFile is the part of the platform's stream inventory (platform/internal/inventory) the mapper reads.
type invFile struct {
	Networks []struct {
		Code     string `json:"code"`
		Stations []struct {
			Code    string `json:"code"`
			Streams []struct {
				SID        string     `json:"sid"`
				Kind       string     `json:"kind"`
				Location   string     `json:"location"`
				Channel    string     `json:"channel"`
				SampleRate float64    `json:"sample_rate"`
				Start      *time.Time `json:"start"`
				End        *time.Time `json:"end"`
			} `json:"streams"`
		} `json:"stations"`
	} `json:"networks"`
}

type draftEntry struct {
	SystemID   string  `json:"system_id"`
	StreamID   string  `json:"stream_id"`
	SID        string  `json:"sid"`
	Kind       string  `json:"kind,omitempty"` // data or status
	SampleRate float64 `json:"sample_rate"`
	Note       string  `json:"note,omitempty"`
}

type candidate struct{ sid, station string }

// matchStreams maps each draft entry and returns the result, plus the entries it could not settle.
func matchStreams(draft []draftEntry, inv invFile, pins map[string]string, at time.Time) (out []draftEntry, problems []string) {
	byKey := map[string][]candidate{} // station prefix | component | rate
	for _, n := range inv.Networks {
		for _, st := range n.Stations {
			for _, x := range st.Streams {
				if len(x.Channel) != 3 {
					continue
				}
				if x.Start != nil && at.Before(*x.Start) || x.End != nil && !at.Before(*x.End) {
					continue
				}
				pre := strings.ToUpper(st.Code)
				if len(pre) > 4 {
					pre = pre[:4]
				}
				// Status blocks go to the station's log channel; data blocks to the channel with that orientation
				// and rate.
				k := fmt.Sprintf("%s|%c|%g", pre, x.Channel[2], x.SampleRate)
				if x.SampleRate == 0 {
					if x.Channel != "LOG" {
						continue
					}
					k = pre + "|status"
				}
				byKey[k] = append(byKey[k], candidate{x.SID, n.Code + "." + st.Code})
			}
		}
	}
	for _, d := range draft {
		e := d
		e.Note = ""
		if sid, ok := pins[d.SystemID+"/"+d.StreamID]; ok {
			if sid == "" {
				continue // pinned as intentionally unmapped: the gateway reports it as discovered and drops it
			}
			e.SID = sid
			out = append(out, e)
			continue
		}
		if len(d.StreamID) != 6 {
			problems = append(problems, fmt.Sprintf("%s/%s: not a 6-character stream ID; pin it", d.SystemID, d.StreamID))
			continue
		}
		k := fmt.Sprintf("%s|%c|%g", strings.ToUpper(d.StreamID[:4]), d.StreamID[4], d.SampleRate)
		if d.Kind == "status" {
			k = strings.ToUpper(d.StreamID[:4]) + "|status"
		}
		switch c := byKey[k]; len(c) {
		case 1:
			e.SID = c[0].sid
			out = append(out, e)
		case 0:
			problems = append(problems, fmt.Sprintf("%s/%s (%g Hz): no inventory channel matches; pin it or leave it unmapped",
				d.SystemID, d.StreamID, d.SampleRate))
		default:
			var opts []string
			for _, x := range c {
				opts = append(opts, x.sid)
			}
			problems = append(problems, fmt.Sprintf("%s/%s (%g Hz): %d channels match (%s); pin one",
				d.SystemID, d.StreamID, d.SampleRate, len(c), strings.Join(opts, ", ")))
		}
	}
	// One SID fed by two streams would interleave two signals in one channel.
	used := map[string]string{}
	for _, e := range out {
		if prev, dup := used[e.SID]; dup {
			problems = append(problems, fmt.Sprintf("%s is mapped from both %s and %s/%s", e.SID, prev, e.SystemID, e.StreamID))
		}
		used[e.SID] = e.SystemID + "/" + e.StreamID
	}
	sort.Slice(out, func(i, j int) bool { return out[i].SystemID+out[i].StreamID < out[j].SystemID+out[j].StreamID })
	return out, problems
}

func buildMap(args []string) int {
	fs := flag.NewFlagSet("map", flag.ExitOnError)
	draftPath := fs.String("draft", "", "draft mapping from screamcap inspect -map-out")
	invPath := fs.String("inventory", "", "platform stream inventory (inventory.json)")
	pinsPath := fs.String("pins", "", `optional {"SYSTEM/STREAM": "FDSN:..."} overrides; "" keeps a stream unmapped`)
	outPath := fs.String("out", "scream-map.json", "where to write the mapping")
	_ = fs.Parse(args)
	if *draftPath == "" || *invPath == "" {
		fs.Usage()
		return 2
	}
	var draft struct {
		Streams []draftEntry `json:"streams"`
	}
	var inv invFile
	pins := map[string]string{}
	for path, v := range map[string]any{*draftPath: &draft, *invPath: &inv} {
		b, err := os.ReadFile(path)
		if err == nil {
			err = json.Unmarshal(b, v)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, path+":", err)
			return 1
		}
	}
	if *pinsPath != "" {
		b, err := os.ReadFile(*pinsPath)
		if err == nil {
			err = json.Unmarshal(b, &pins)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, *pinsPath+":", err)
			return 1
		}
	}
	out, problems := matchStreams(draft.Streams, inv, pins, time.Now())
	type entry struct {
		SystemID string `json:"system_id"`
		StreamID string `json:"stream_id"`
		SID      string `json:"sid"`
	}
	m := struct {
		Kind    string  `json:"kind"`
		Streams []entry `json:"streams"`
	}{Kind: "scream"}
	for _, e := range out {
		m.Streams = append(m.Streams, entry{e.SystemID, e.StreamID, e.SID})
	}
	b, _ := json.MarshalIndent(m, "", "  ")
	if err := os.WriteFile(*outPath, append(b, '\n'), 0o640); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	fmt.Fprintf(os.Stderr, "mapped %d of %d streams into %s\n", len(out), len(draft.Streams), *outPath)
	for _, p := range problems {
		fmt.Fprintln(os.Stderr, "UNRESOLVED", p)
	}
	if len(problems) > 0 {
		return 1
	}
	return 0
}
