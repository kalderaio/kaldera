package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

func readErrors(t *testing.T) map[string]errorCode {
	t.Helper()
	var in struct {
		Errors map[string]errorCode `yaml:"errors"`
	}
	if err := readYAML("../../../"+errorsIn, &in); err != nil {
		t.Fatal(err)
	}
	return in.Errors
}

func TestRejectsBadErrorCodes(t *testing.T) {
	text := errorText{"Why.", "Do this."}
	ok := errorCode{Status: 409, EN: text, ID: text}
	if err := checkErrors(map[string]errorCode{"in_use": ok, "gas.in_use": ok}); err != nil {
		t.Error(err)
	}
	for name, c := range map[string]errorCode{
		"InUse":        ok,
		"gas.a.b":      ok,
		"gas.no_fix":   {Status: 409, EN: errorText{Cause: "Why."}, ID: text},
		"gas.no_id":    {Status: 409, EN: text},
		"gas.a_status": {Status: 200, EN: text, ID: text},
		"gas.braces":   {Status: 409, EN: errorText{"Why {x}.", "Do."}, ID: text},
	} {
		if checkErrors(map[string]errorCode{name: c}) == nil {
			t.Errorf("%s accepted", name)
		}
	}
	if checkErrors(map[string]errorCode{"gas.in_use": ok, "gas_in_use": ok}) == nil {
		t.Error("two codes with one constant accepted")
	}
}

// Every code is refused with somewhere, and a service's own code only by that service or by one that calls it.
func TestEveryErrorCodeIsUsed(t *testing.T) {
	codes := readErrors(t)
	byName := map[string]string{}
	for c := range codes {
		byName[goErrorName(c)] = c
	}
	use := regexp.MustCompile(`apierr\.([A-Z]\w+)`)
	refused := regexp.MustCompile(`(?:Refuse|RefuseWith|Write|WriteReply)\((?:w, |rec, |c\.W, |u\.ResponseWriter, )?apierr\.([A-Z]\w+)`)
	used := map[string]bool{}
	err := filepath.WalkDir("../../internal", func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		for _, m := range use.FindAllStringSubmatch(string(b), -1) {
			if c := byName[m[1]]; c != "" {
				used[c] = true
			}
		}
		for _, m := range refused.FindAllStringSubmatch(string(b), -1) {
			if service, _, own := strings.Cut(byName[m[1]], "."); own && filepath.Base(filepath.Dir(path)) != service {
				t.Errorf("%s refuses with %s, a code of another service", path, byName[m[1]])
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for c := range codes {
		if !used[c] {
			t.Errorf("no service refuses with %s: remove it from %s, or use it", c, errorsIn)
		}
	}
}

func TestSpecsShareTheErrorSchema(t *testing.T) {
	var first string
	for _, s := range sortedKeys(docEN.services) {
		var spec struct {
			Components struct {
				Schemas map[string]yaml.Node `yaml:"schemas"`
			} `yaml:"components"`
		}
		b, err := os.ReadFile("../../../contracts/openapi/" + s + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		if err := yaml.Unmarshal(b, &spec); err != nil {
			t.Fatal(err)
		}
		n := spec.Components.Schemas["Error"]
		out, _ := yaml.Marshal(&n)
		if first == "" {
			first = string(out)
		}
		if string(out) != first || !strings.Contains(string(out), "request_id") {
			t.Errorf("%s.yaml: its Error schema differs from the other services'", s)
		}
	}
}
