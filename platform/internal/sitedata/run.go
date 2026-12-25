package sitedata

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Select returns the named areas in import order; no names means every area.
func Select(names []string) ([]Area, error) {
	if len(names) == 0 {
		return Areas(), nil
	}
	for _, n := range names {
		if AreaByName(n) == nil {
			return nil, fmt.Errorf("unknown area %q", n)
		}
	}
	var out []Area
	for _, a := range areas {
		if slices.Contains(names, a.Name()) {
			out = append(out, a)
		}
	}
	return out, nil
}

// ErrNoPreciseLocation refuses an export of station coordinates to someone who may not read them.
var ErrNoPreciseLocation = fmt.Errorf("these areas hold precise station coordinates, which your account may not read: " +
	"export with -withhold-locations, or ask for the precise-location permission")

// Export reads the areas from the site into a bundle directory. Areas with coordinates need the precise-location
// permission unless withhold leaves the coordinates out.
func Export(ctx context.Context, s *Site, dir string, sel []Area, withhold bool) ([]string, error) {
	if !withhold && slices.ContainsFunc(sel, func(a Area) bool { return len(a.Restricted()) > 0 }) {
		ok, err := s.C.PreciseLocations(ctx)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, ErrNoPreciseLocation
		}
	}
	b := &Bundle{Dir: dir, Files: map[string]*File{}}
	var files []*File
	for _, a := range sel {
		f, err := a.Export(ctx, s, withhold)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", a.Name(), err)
		}
		files = append(files, f)
		b.Files[a.Name()] = f
	}
	m := Manifest{Site: siteName(ctx, s), ExportedAt: time.Now().UTC().Format(time.RFC3339)}
	if err := WriteBundle(dir, m, files); err != nil {
		return nil, err
	}
	return Validate(b), nil
}

func siteName(ctx context.Context, s *Site) string {
	var out struct {
		Observatory struct {
			Name string `json:"name"`
		} `json:"observatory"`
	}
	if s.C.Do(ctx, http.MethodGet, "iam", "/v1/settings", nil, &out) != nil {
		return ""
	}
	return out.Observatory.Name
}

// Validate checks every area file of a bundle offline.
func Validate(b *Bundle) []string {
	var errs []string
	for _, a := range areas {
		if f := b.Files[a.Name()]; f != nil {
			errs = append(errs, numbered(a.Validate(f, b), a.Name()+".yaml: ")...)
		}
	}
	return errs
}

// Import plans each selected area that the bundle holds and, with apply, writes it before planning the next, so
// later areas find what earlier ones created. It stops at the first refusal for want of a step-up.
func Import(ctx context.Context, s *Site, b *Bundle, sel []Area, apply bool, report func(*Plan)) error {
	if errs := Validate(b); len(errs) > 0 {
		return fmt.Errorf("the bundle is not valid:\n  %s", strings.Join(errs, "\n  "))
	}
	for _, a := range sel {
		f := b.Files[a.Name()]
		if f == nil {
			continue
		}
		p, err := a.Plan(ctx, s, f)
		if err != nil {
			return fmt.Errorf("%s: %w", a.Name(), err)
		}
		if apply && p.Pending() {
			if err := a.Apply(ctx, s, f, p); err != nil {
				report(p)
				return fmt.Errorf("%s: %w", a.Name(), err)
			}
		}
		report(p)
	}
	return nil
}

// Print writes a plan for people to read.
func Print(w io.Writer, p *Plan, verbose bool) {
	a := AreaByName(p.Area)
	fmt.Fprintf(w, "%s: %s\n", p.Area, a.Title())
	counts := map[string]int{}
	for _, it := range p.Items {
		counts[it.Action]++
		if it.Action == Unchanged || (it.Action == SiteOnly && !verbose) {
			continue
		}
		mark := map[string]string{Add: "+", Change: "~", Blocked: "!", SiteOnly: "·"}[it.Action]
		state := ""
		switch {
		case it.Error != "":
			state = "  FAILED: " + it.Error
		case it.Done:
			state = "  done"
		}
		fmt.Fprintf(w, "  %s %s/%s%s\n", mark, it.Section, it.Key, state)
		if it.Note != "" {
			fmt.Fprintf(w, "      %s\n", it.Note)
		}
		for i, c := range it.Changes {
			if i == 20 && !verbose {
				fmt.Fprintf(w, "      … %d more\n", len(it.Changes)-i)
				break
			}
			fmt.Fprintf(w, "      %s: %s → %s\n", c.Path, short(c.Old), short(c.New))
		}
	}
	fmt.Fprintf(w, "  %d to add, %d to change, %d unchanged, %d blocked, %d only on the site (kept)\n",
		counts[Add], counts[Change], counts[Unchanged], counts[Blocked], counts[SiteOnly])
}

func short(v any) string {
	if v == nil {
		return "—"
	}
	s := scalar(v)
	if r := []rune(s); len(r) > 80 {
		s = string(r[:79]) + "…"
	}
	return s
}
