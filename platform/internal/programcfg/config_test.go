package programcfg

import (
	"strings"
	"testing"
)

func TestNormalize(t *testing.T) {
	got, err := Normalize(map[string]string{"port": "502", "HOST_1": "a"})
	if err != nil || got["PORT"] != "502" || got["HOST_1"] != "a" || len(got) != 2 {
		t.Fatal(got, err)
	}
	if got, err := Normalize(nil); got != nil || err != nil {
		t.Fatal(got, err)
	}
	many := map[string]string{}
	for i := range MaxKeys + 1 {
		many["K"+strings.Repeat("A", i+1)] = ""
	}
	for name, cfg := range map[string]map[string]string{
		"dash":       {"A-B": "x"},
		"empty":      {"": "x"},
		"long key":   {strings.Repeat("K", 65): "x"},
		"long value": {"K": strings.Repeat("x", MaxValueBytes+1)},
		"nul":        {"K": "a\x00b"},
		"case clash": {"k": "1", "K": "2"},
		"too many":   many,
	} {
		if _, err := Normalize(cfg); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
}
