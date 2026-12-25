package release

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPackAndUnpack(t *testing.T) {
	src := t.TempDir()
	_ = os.WriteFile(filepath.Join(src, "main.py"), []byte("print('hi')\n"), 0o644)
	_ = os.MkdirAll(filepath.Join(src, "lib"), 0o755)
	_ = os.WriteFile(filepath.Join(src, "lib", "run"), []byte("#!/bin/sh\n"), 0o755)
	m := Manifest{Name: "so2-sensor", Version: "1.0.0", Command: []string{"python3", "-I", "main.py"}}
	b, err := Pack(src, m)
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "out")
	got, err := Unpack(bytes.NewReader(b), dest, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if got.Name != "so2-sensor" || got.Command[2] != "main.py" {
		t.Fatalf("manifest %+v", got)
	}
	if info, err := os.Stat(filepath.Join(dest, "lib", "run")); err != nil || info.Mode()&0o100 == 0 {
		t.Fatal("an executable file lost its exec bit")
	}
	if _, err := Unpack(bytes.NewReader(b), filepath.Join(t.TempDir(), "small"), 10); err == nil {
		t.Fatal("the size limit was not enforced")
	}
}

func bundle(t *testing.T, entries map[string]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for name, typ := range entries {
		h := &tar.Header{Name: name, Mode: 0o644, Typeflag: typ}
		if typ == tar.TypeSymlink {
			h.Linkname = "/etc/passwd"
		}
		_ = tw.WriteHeader(h)
	}
	_ = tw.Close()
	_ = gz.Close()
	return buf.Bytes()
}

func TestUnpackRefusesEscapes(t *testing.T) {
	for name, entries := range map[string]map[string]byte{
		"parent":   {"../evil": tar.TypeReg},
		"absolute": {"/etc/evil": tar.TypeReg},
		"symlink":  {"link": tar.TypeSymlink},
		"device":   {"dev": tar.TypeChar},
		"nested":   {"a/../../evil": tar.TypeReg},
	} {
		if _, err := Unpack(bytes.NewReader(bundle(t, entries)), filepath.Join(t.TempDir(), "x"), 1<<20); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
	if _, err := Unpack(bytes.NewReader(bundle(t, map[string]byte{"main.py": tar.TypeReg})), filepath.Join(t.TempDir(), "y"), 1<<20); err == nil || !strings.Contains(err.Error(), "manifest") {
		t.Fatalf("a bundle without a manifest: %v", err)
	}
}
