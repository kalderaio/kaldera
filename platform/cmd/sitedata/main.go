// Command sitedata moves an observatory's master data between a running site and a bundle of YAML files that people
// review and keep in version control. It works through the services' APIs with a person's own token, so each change
// needs that person's permissions and is audited by the service that makes it.
//
//	sitedata areas                                  what each area holds
//	sitedata export [-areas a,b] [-withhold-locations] DIR
//	sitedata import [-areas a,b] [-apply] [-json] [-v] DIR    a dry run unless -apply
//	sitedata validate DIR...                        offline checks, also run by make check
//
//	SITEDATA_URL         the console's address, whose /api/<service>/ routes reach the services (default
//	                     http://localhost:5173)
//	SITEDATA_TOKEN_FILE  a file holding the token of a sign-in with a second factor. Changes to people's access
//	                     need that factor from the last ten minutes; when it is older the import stops and says so,
//	                     and running it again after a fresh sign-in applies only what still differs.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/sitedata"
)

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	var err error
	switch os.Args[1] {
	case "areas":
		for _, a := range sitedata.Areas() {
			restricted := ""
			if len(a.Restricted()) > 0 {
				restricted = "  (precise coordinates)"
			}
			fmt.Printf("%-14s %s%s\n", a.Name(), a.Title(), restricted)
		}
	case "export":
		err = export(ctx, os.Args[2:])
	case "import":
		err = importCmd(ctx, os.Args[2:])
	case "validate":
		err = validate(os.Args[2:])
	default:
		usage()
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "sitedata:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, "usage: sitedata areas | export [-areas a,b] [-withhold-locations] DIR | import [-areas a,b] [-apply] [-json] [-v] DIR | validate DIR...")
	os.Exit(2)
}

func site() (*sitedata.Site, error) {
	base := os.Getenv("SITEDATA_URL")
	if base == "" {
		base = "http://localhost:5173"
	}
	path := os.Getenv("SITEDATA_TOKEN_FILE")
	if path == "" {
		return nil, errors.New("set SITEDATA_TOKEN_FILE to a file holding your sign-in token")
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	tok := strings.TrimSpace(string(b))
	if tok == "" {
		return nil, fmt.Errorf("%s is empty", path)
	}
	return sitedata.NewSite(&sitedata.Client{Base: base, Token: tok}), nil
}

func areaList(s string) []string {
	var out []string
	for _, a := range strings.Split(s, ",") {
		if a = strings.TrimSpace(a); a != "" {
			out = append(out, a)
		}
	}
	return out
}

func export(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("export", flag.ExitOnError)
	names := fs.String("areas", "", "comma-separated areas (default all)")
	withhold := fs.Bool("withhold-locations", false, "leave precise station coordinates out")
	_ = fs.Parse(args)
	if fs.NArg() != 1 {
		usage()
	}
	sel, err := sitedata.Select(areaList(*names))
	if err != nil {
		return err
	}
	s, err := site()
	if err != nil {
		return err
	}
	problems, err := sitedata.Export(ctx, s, fs.Arg(0), sel, *withhold)
	if err != nil {
		return err
	}
	for _, p := range problems {
		fmt.Fprintln(os.Stderr, "warning:", p)
	}
	fmt.Printf("exported %d areas to %s\n", len(sel), fs.Arg(0))
	return nil
}

func importCmd(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("import", flag.ExitOnError)
	names := fs.String("areas", "", "comma-separated areas (default all in the bundle)")
	apply := fs.Bool("apply", false, "write the changes (default: only show them)")
	asJSON := fs.Bool("json", false, "print the plans as JSON")
	verbose := fs.Bool("v", false, "show every change and the records only on the site")
	_ = fs.Parse(args)
	if fs.NArg() != 1 {
		usage()
	}
	b, err := sitedata.ReadBundle(fs.Arg(0))
	if err != nil {
		return err
	}
	sel, err := sitedata.Select(areaList(*names))
	if err != nil {
		return err
	}
	s, err := site()
	if err != nil {
		return err
	}
	var plans []*sitedata.Plan
	failed := false
	err = sitedata.Import(ctx, s, b, sel, *apply, func(p *sitedata.Plan) {
		if p.Items == nil {
			p.Items = []*sitedata.Item{}
		}
		plans = append(plans, p)
		for _, it := range p.Items {
			failed = failed || it.Error != ""
		}
		if !*asJSON {
			sitedata.Print(os.Stdout, p, *verbose)
		}
	})
	if *asJSON {
		out := map[string]any{"applied": *apply, "at": time.Now().UTC(), "areas": plans}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		_ = enc.Encode(out)
	}
	if err != nil {
		return err
	}
	if failed {
		return errors.New("some changes failed; see above")
	}
	if !*apply && !*asJSON {
		fmt.Fprintln(os.Stderr, "dry run: nothing was written; add -apply to write")
	}
	return nil
}

func validate(dirs []string) error {
	if len(dirs) == 0 {
		usage()
	}
	bad := false
	for _, d := range dirs {
		b, err := sitedata.ReadBundle(d)
		if err != nil {
			fmt.Fprintf(os.Stderr, "%s: %v\n", d, err)
			bad = true
			continue
		}
		for _, e := range sitedata.Validate(b) {
			fmt.Fprintf(os.Stderr, "%s: %s\n", d, e)
			bad = true
		}
	}
	if bad {
		return errors.New("invalid bundle")
	}
	return nil
}
