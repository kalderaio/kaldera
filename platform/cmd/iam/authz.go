package main

import (
	"bytes"
	"context"
	"fmt"
	"os"

	"gopkg.in/yaml.v3"

	"github.com/openkaldera/kaldera/platform/internal/authz"
)

func authzCmd(ctx context.Context, az *authz.Authorizer, args []string) int {
	switch {
	case len(args) == 1 && args[0] == "bootstrap":
		c, ok := az.Backend().(*authz.Client)
		if !ok {
			fmt.Fprintln(os.Stderr, "iam authz bootstrap: not an OpenFGA client")
			return 1
		}
		store, model, err := c.Bootstrap(ctx)
		if err != nil {
			fmt.Fprintln(os.Stderr, "iam authz bootstrap:", err)
			return 1
		}
		if err := az.Write(ctx, authz.ServiceGrants, nil); err != nil {
			fmt.Fprintln(os.Stderr, "iam authz bootstrap: service grants:", err)
			return 1
		}
		fmt.Printf("store %s (%s), model %s (content %s), %d service grants\n", c.StoreName, store, model, az.Model().Hash()[:12], len(authz.ServiceGrants))
		return 0
	case len(args) == 2 && args[0] == "seed":
		n, err := seed(ctx, az, args[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, "iam authz seed:", err)
			return 1
		}
		fmt.Printf("%d relationships written from %s\n", n, args[1])
		return 0
	case len(args) == 4 && args[0] == "check":
		ok, err := az.Check(ctx, args[1], args[2], args[3])
		if err != nil {
			fmt.Fprintln(os.Stderr, "iam authz check:", err)
			return 1
		}
		fmt.Println(ok)
		if !ok {
			return 3
		}
		return 0
	}
	fmt.Fprintln(os.Stderr, "usage: iam authz bootstrap | seed FILE | check PRINCIPAL PERMISSION RESOURCE")
	return 2
}

// seed writes the tuples listed in path, a hundred at a time; writing them again changes nothing.
func seed(ctx context.Context, az *authz.Authorizer, path string) (int, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0, err
	}
	var doc struct {
		Tuples []authz.Tuple `yaml:"tuples"`
	}
	dec := yaml.NewDecoder(bytes.NewReader(b))
	dec.KnownFields(true)
	if err := dec.Decode(&doc); err != nil {
		return 0, fmt.Errorf("%s: %w", path, err)
	}
	ts := doc.Tuples
	for len(ts) > 0 {
		n := min(len(ts), 100)
		if err := az.Write(ctx, ts[:n], nil); err != nil {
			return 0, err
		}
		ts = ts[n:]
	}
	return len(doc.Tuples), nil
}
