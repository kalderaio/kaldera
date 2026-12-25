package health

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/settingsdoc"
)

func TestValidateSettings(t *testing.T) {
	for _, c := range []struct {
		scope, doc string
		ok         bool
	}{
		{"platform", `{"stale_after":"1m","kafka_lag":{"after":"15m","groups":{"g":"off"}},"owners":{"streams":{"team":"ops"}},"apps":[{"name":"rsam","input_channel":"HHZ","output_location":"RS","output_channel":"UXZ","freshness":"5m"}]}`, true},
		{"platform", `{"stale_after":"soon"}`, false},
		{"platform", `{"kafka_lag":{"after":"off"}}`, false},
		{"platform", `{"owners":{"kitchen":{"team":"x"}}}`, false},
		{"platform", `{"apps":[{"name":"rsam","input_channel":"HZ","output_location":"RS","output_channel":"UXZ","freshness":"5m"}]}`, false},
		{"platform", `{"typo":1}`, false},
		{"gateway:gw-a", `{"canary_sid":"FDSN:XX_GWA__L_Y_C"}`, false},
		{"thresholds", `{}`, false},
	} {
		_, err := ValidateSettings(c.scope, json.RawMessage(c.doc))
		if (err == nil) != c.ok {
			t.Errorf("%s %s: err %v", c.scope, c.doc, err)
		}
		if err != nil && !errors.Is(err, settingsdoc.ErrInvalid) {
			t.Errorf("%s: not ErrInvalid: %v", c.scope, err)
		}
	}
}

func TestSeedAndRules(t *testing.T) {
	seed := filepath.Join(t.TempDir(), "health.json")
	_ = os.WriteFile(seed, []byte(`{"kind":"health.rules","scopes":{
		"platform":{"stale_after":"90s","owners":{"streams":{"team":"data"}},"kafka_lag":{"after":"10m","groups":{"slow":"1h"}},"apps":[]}}}`), 0o600)
	s := settingsdoc.New(&settingsdoc.File{})
	ctx := context.Background()
	if ok, err := s.SeedFile(ctx, seed, SettingsKind, ValidateSettings); err != nil || !ok {
		t.Fatalf("seed: %v %v", ok, err)
	}
	r := RulesFrom(s.Current())
	if r.StaleAfter != "90s" || r.Owners["streams"].Team != "data" || r.KafkaLag.Groups["slow"] != "1h" {
		t.Fatalf("rules: %+v", r)
	}
	if ok, _ := s.SeedFile(ctx, seed, SettingsKind, ValidateSettings); ok {
		t.Fatal("seeded twice")
	}
}
