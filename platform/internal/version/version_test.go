package version

import "testing"

func TestReleaseFromThePod(t *testing.T) {
	t.Setenv("KALDERA_RELEASE", "")
	if got := Get().Release; got != "0.0.0-dev" {
		t.Fatalf("unset: %q", got)
	}
	t.Setenv("KALDERA_RELEASE", "1.4.1")
	old := Inputs
	Inputs = "sha256:abc"
	defer func() { Inputs = old }()
	if got := Get(); got.Release != "1.4.1" || got.Inputs != "sha256:abc" {
		t.Fatalf("%+v", got)
	}
}
