package iam

import "testing"

func TestNormaliseEmail(t *testing.T) {
	good := map[string]string{
		"Alice@Example.com":       "alice@example.com",
		"  ops.team@example.id  ": "ops.team@example.id",
	}
	for in, want := range good {
		got, err := NormaliseEmail(in)
		if err != nil || got != want {
			t.Fatalf("NormaliseEmail(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	bad := []string{"", "alice", "alice@", "@example.com", "Alice <a@b.com>", "a@b", "a b@c.com"}
	for _, in := range bad {
		if _, err := NormaliseEmail(in); err == nil {
			t.Fatalf("NormaliseEmail(%q) accepted", in)
		}
	}
}
