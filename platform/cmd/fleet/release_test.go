package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/shared/release"
)

func run(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := releaseCommand(args, &out, &errOut)
	return code, strings.TrimSpace(out.String()), errOut.String()
}

func TestKeygenSignUpload(t *testing.T) {
	dir := t.TempDir()
	keyFile := filepath.Join(dir, "release.key")
	code, pub, errOut := run(t, "keygen", "-out", keyFile)
	if code != 0 {
		t.Fatal(errOut)
	}
	if fi, err := os.Stat(keyFile); err != nil || fi.Mode().Perm() != 0o600 {
		t.Fatalf("private key file: %v %v", fi, err)
	}
	if code, _, _ := run(t, "keygen", "-out", keyFile); code == 0 {
		t.Fatal("keygen overwrote a key")
	}
	keys, err := release.ParsePublicKeys(pub)
	if err != nil {
		t.Fatal(err)
	}
	bin := filepath.Join(dir, "agent")
	os.WriteFile(bin, []byte("the agent binary"), 0o755)
	code, sig, errOut := run(t, "sign", "-key", keyFile, "-version", "0.2.0", "-platform", "linux-arm64", "-in", bin)
	if code != 0 {
		t.Fatal(errOut)
	}
	sum, _ := fileSHA256(bin)
	if err := release.Verify(keys, release.Standard, "0.2.0", "linux-arm64", sum, sig); err != nil {
		t.Fatal(err)
	}
	if code, _, _ := run(t, "sign", "-key", keyFile, "-version", "bad version", "-platform", "linux-arm64", "-in", bin); code == 0 {
		t.Fatal("signed an invalid version")
	}

	var got http.Header
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/fleet/v1/releases" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		got, body = r.Header.Clone(), mustRead(r.Body)
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"version":"0.2.0"}`))
	}))
	defer srv.Close()
	sigFile := filepath.Join(dir, "agent.sig")
	os.WriteFile(sigFile, []byte(sig+"\n"), 0o644)
	code, out, errOut := run(t, "upload", "-url", srv.URL+"/api/fleet/", "-token", "tok-1", "-version", "0.2.0",
		"-platform", "linux-arm64", "-sig", "@"+sigFile, "-in", bin)
	if code != 0 || out != `{"version":"0.2.0"}` {
		t.Fatal(code, out, errOut)
	}
	if got.Get("Authorization") != "Bearer tok-1" || got.Get("X-Release-Signature") != sig || got.Get("X-Release-Version") != "0.2.0" ||
		got.Get("X-Release-Platform") != "linux-arm64" || string(body) != "the agent binary" {
		t.Fatalf("%v %q", got, body)
	}
}

func mustRead(r io.Reader) []byte {
	b, _ := io.ReadAll(r)
	return b
}

func TestProgramPackSignUpload(t *testing.T) {
	dir := t.TempDir()
	keyFile := filepath.Join(dir, "release.key")
	_, pub, _ := run(t, "keygen", "-out", keyFile)
	keys, _ := release.ParsePublicKeys(pub)
	src := filepath.Join(dir, "src")
	os.Mkdir(src, 0o755)
	os.WriteFile(filepath.Join(src, "main.py"), []byte("print(1)\n"), 0o644)
	prog := func(args ...string) (int, string, string) {
		var out, errOut bytes.Buffer
		code := programCommand(args, &out, &errOut)
		return code, strings.TrimSpace(out.String()), errOut.String()
	}
	bundle := filepath.Join(dir, "so2.tar.gz")
	if code, _, errOut := prog("pack", "-name", "so2", "-version", "1.0.0", "-dir", src, "-cmd", "python3 -I  main.py", "-out", bundle); code != 0 {
		t.Fatal(errOut)
	}
	if code, _, _ := prog("pack", "-name", "so2", "-version", "1.0.0", "-dir", src, "-cmd", "python3", "-out", bundle); code == 0 {
		t.Fatal("pack overwrote a bundle")
	}
	if code, _, _ := prog("pack", "-name", "so2", "-version", "1.0.0", "-dir", src, "-cmd", "x", "-arg", "y", "-out", bundle+"2"); code == 0 {
		t.Fatal("-cmd and -arg together were accepted")
	}
	spaced := filepath.Join(dir, "spaced.tar.gz")
	if code, _, errOut := prog("pack", "-name", "so2", "-version", "1.0.1", "-dir", src, "-arg", "python3", "-arg", "my script.py", "-out", spaced); code != 0 {
		t.Fatal(errOut)
	}
	for path, want := range map[string][]string{bundle: {"python3", "-I", "main.py"}, spaced: {"python3", "my script.py"}} {
		f, _ := os.Open(path)
		m, err := release.Unpack(f, filepath.Join(t.TempDir(), "u"), 1<<20)
		f.Close()
		if err != nil || m.Name != "so2" || strings.Join(m.Command, "|") != strings.Join(want, "|") {
			t.Fatalf("%s: %+v %v", path, m, err)
		}
	}

	code, sig, errOut := prog("sign", "-key", keyFile, "-name", "so2", "-version", "1.0.0", "-platform", "any", "-in", bundle)
	if code != 0 {
		t.Fatal(errOut)
	}
	sum, _ := fileSHA256(bundle)
	if err := release.VerifyProgram(keys, "so2", "1.0.0", "any", sum, sig); err != nil {
		t.Fatal(err)
	}
	if code, _, _ := prog("sign", "-key", keyFile, "-name", "Bad", "-version", "1.0.0", "-platform", "any", "-in", bundle); code == 0 {
		t.Fatal("signed an invalid name")
	}

	var got http.Header
	var body []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/programs/so2/releases" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		got, body = r.Header.Clone(), mustRead(r.Body)
		w.WriteHeader(http.StatusCreated)
		w.Write([]byte(`{"name":"so2"}`))
	}))
	defer srv.Close()
	code, out, errOut := prog("upload", "-url", srv.URL, "-token", "tok-1", "-name", "so2", "-version", "1.0.0", "-platform", "any", "-sig", sig, "-in", bundle)
	want, _ := os.ReadFile(bundle)
	if code != 0 || out != `{"name":"so2"}` || got.Get("X-Release-Signature") != sig || got.Get("X-Release-Platform") != "any" ||
		got.Get("Content-Type") != "application/gzip" || !bytes.Equal(body, want) {
		t.Fatal(code, out, errOut, got)
	}
}
