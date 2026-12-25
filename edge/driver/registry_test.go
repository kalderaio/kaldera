package driver

import (
	"context"
	"testing"
)

type nop struct{}

func (nop) Name() string                            { return "nop" }
func (nop) Open(context.Context, Config) error      { return nil }
func (nop) Configure(context.Context, Config) error { return nil }
func (nop) Read(context.Context) ([]Frame, error)   { return nil, nil }
func (nop) Health(context.Context) (Health, error)  { return Health{OK: true}, nil }
func (nop) Close() error                            { return nil }

func TestRegistry(t *testing.T) {
	Register("test-nop", func(Env) (Driver, error) { return nop{}, nil })
	f, ok := Lookup("test-nop")
	if !ok {
		t.Fatal("registered driver not found")
	}
	if d, err := f(Env{}); err != nil || d.Name() != "nop" {
		t.Fatal(d, err)
	}
	if _, ok := Lookup("missing"); ok {
		t.Fatal("found a driver nobody registered")
	}
	defer func() {
		if recover() == nil {
			t.Fatal("registering a name twice did not panic")
		}
	}()
	Register("test-nop", func(Env) (Driver, error) { return nop{}, nil })
}
