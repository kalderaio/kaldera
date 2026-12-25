package authz

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/openkaldera/kaldera/contracts/go/resname"
)

func TestServiceGrantsFitTheModel(t *testing.T) {
	seen := map[Tuple]bool{}
	for _, g := range ServiceGrants {
		if err := DefaultModel.validate(g); err != nil {
			t.Error(err)
		}
		if seen[g] {
			t.Errorf("%v listed twice", g)
		}
		seen[g] = true
	}
	az := New(NewFake(ServiceGrants...))
	for _, c := range []struct{ user, perm, obj string }{
		{"service:deformation", "registry.network.readPreciseLocation", resname.Platform},
		{"service:thermal", "registry.network.read", resname.Platform},
		{"service:twin", "thermal.data.read", resname.Platform},
		{"service:alarms", "forecast.data.read", resname.Platform},
		{"service:qc", "registry.network.read", resname.Platform},
		{"service:detector", "alarms.signals.write", resname.Platform},
		{"service:locator", "events.events.create", "//events.openkaldera.org/catalogues/main"},
	} {
		ok, err := az.Check(context.Background(), c.user, c.perm, c.obj)
		if err != nil || !ok {
			t.Errorf("%s %s: %v %v", c.user, c.perm, ok, err)
		}
	}
}

// noGrants are the deployed workloads that call no other service as themselves: the platform's core services check
// callers' tokens, and the rest are infrastructure or the console.
var noGrants = map[string]bool{
	"autoscaling": true, "broadcast": true, "console": true, "dataapi": true, "device": true, "events": true,
	"fdsnws": true, "iam": true, "ingest": true, "leader-election": true, "live": true, "live-relay": true,
	"logs": true, "network-policies": true, "notebooks": true, "openfga": true, "pki": true, "projector": true,
	"registry": true, "seedlink": true, "wavearchive": true,
}

func TestTheDetectorSignalsWithoutWritingData(t *testing.T) {
	az := New(NewFake(ServiceGrants...))
	for _, perm := range []string{"gas.readings.write", "lahar.readings.write"} {
		if ok, err := az.Check(context.Background(), "service:detector", perm, resname.Platform); err != nil || ok {
			t.Errorf("%s: %v %v", perm, ok, err)
		}
	}
}

func TestEveryDeployedServiceHasItsGrants(t *testing.T) {
	dirs, err := os.ReadDir(filepath.Join("..", "..", "..", "deploy", "k8s", "base"))
	if err != nil {
		t.Fatal(err)
	}
	granted := map[string]bool{}
	for _, g := range ServiceGrants {
		granted[g.User] = true
	}
	for _, d := range dirs {
		if !d.IsDir() || noGrants[d.Name()] {
			continue
		}
		if !granted["service:"+d.Name()] {
			t.Errorf("deploy/k8s/base/%s has no service grants; add them to ServiceGrants or to noGrants", d.Name())
		}
	}
}
