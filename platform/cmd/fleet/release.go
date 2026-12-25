package main

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/shared/release"
)

const releaseUsage = `usage:
  fleet release keygen -out <private key file>
  fleet release sign -key <private key file> [-flavor F] -version V -platform P -in <binary>
  fleet release upload -url <fleet url> -token <admin token> [-flavor F] -version V -platform P -sig <signature or @file> -in <binary>

-flavor names a custom agent (default standard); its stations install only builds signed for it.`

func releaseCommand(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, releaseUsage)
		return 2
	}
	var err error
	switch args[0] {
	case "keygen":
		err = keygen(args[1:], stdout)
	case "sign":
		err = sign(args[1:], stdout)
	case "upload":
		err = upload(args[1:], stdout)
	default:
		fmt.Fprintln(stderr, releaseUsage)
		return 2
	}
	if errors.Is(err, flag.ErrHelp) {
		return 2
	}
	if err != nil {
		fmt.Fprintln(stderr, "fleet release "+args[0]+":", err)
		return 1
	}
	return 0
}

func flags(name string) *flag.FlagSet {
	return flag.NewFlagSet("fleet release "+name, flag.ContinueOnError)
}

func keygen(args []string, stdout io.Writer) error {
	fs := flags("keygen")
	out := fs.String("out", "", "file to write the private key to (created, never overwritten)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *out == "" {
		return errors.New("-out is required")
	}
	priv, pub, err := release.GenerateKey()
	if err != nil {
		return err
	}
	f, err := os.OpenFile(*out, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintln(f, priv); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	fmt.Fprintln(stdout, pub)
	return nil
}

func fileSHA256(path string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func sign(args []string, stdout io.Writer) error {
	fs := flags("sign")
	keyFile := fs.String("key", "", "private key file")
	flavor := fs.String("flavor", release.Standard, "agent flavor: standard, or a custom agent's own")
	version := fs.String("version", "", "release version, e.g. 0.2.0")
	platform := fs.String("platform", "", "os-arch, e.g. linux-arm64")
	in := fs.String("in", "", "the agent binary")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *keyFile == "" || *in == "" {
		return errors.New("-key and -in are required")
	}
	if err := release.CheckAgent(*flavor, *version, *platform); err != nil {
		return err
	}
	b, err := os.ReadFile(*keyFile)
	if err != nil {
		return err
	}
	key, err := release.ParsePrivateKey(string(b))
	if err != nil {
		return err
	}
	sum, err := fileSHA256(*in)
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, release.Sign(key, *flavor, *version, *platform, sum))
	return nil
}

func upload(args []string, stdout io.Writer) error {
	fs := flags("upload")
	base := fs.String("url", "", "the fleet service, e.g. https://platform.example/api/fleet")
	token := fs.String("token", "", "an admin token")
	flavor := fs.String("flavor", release.Standard, "agent flavor the build was signed for")
	version := fs.String("version", "", "release version")
	platform := fs.String("platform", "", "os-arch")
	sig := fs.String("sig", "", "the signature, or @file holding it")
	in := fs.String("in", "", "the agent binary")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *base == "" || *token == "" || *sig == "" || *in == "" {
		return errors.New("-url, -token, -sig and -in are required")
	}
	if err := release.CheckAgent(*flavor, *version, *platform); err != nil {
		return err
	}
	signature, err := readSignature(*sig)
	if err != nil {
		return err
	}
	return post(strings.TrimRight(*base, "/")+"/v1/releases", *token, *in, "application/octet-stream", map[string]string{
		"X-Release-Flavor": *flavor, "X-Release-Version": *version, "X-Release-Platform": *platform, "X-Release-Signature": signature}, stdout)
}

// readSignature takes the signature itself, or @file holding it.
func readSignature(sig string) (string, error) {
	if p, ok := strings.CutPrefix(sig, "@"); ok {
		b, err := os.ReadFile(p)
		if err != nil {
			return "", err
		}
		sig = string(b)
	}
	return strings.TrimSpace(sig), nil
}

// post uploads the file at in to url and writes the response body to stdout.
func post(url, token, in, contentType string, headers map[string]string, stdout io.Writer) error {
	f, err := os.Open(in)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	req, err := http.NewRequest(http.MethodPost, url, f)
	if err != nil {
		return err
	}
	req.ContentLength = st.Size()
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", contentType)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := (&http.Client{Timeout: 30 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	switch resp.StatusCode {
	case http.StatusCreated, http.StatusOK:
		stdout.Write(body)
		return nil
	default:
		return fmt.Errorf("%s: %s", resp.Status, strings.TrimSpace(string(body)))
	}
}
