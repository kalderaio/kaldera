package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"net/url"
	"os"
	"strings"

	"github.com/openkaldera/kaldera/shared/release"
)

const programUsage = `usage:
  fleet program pack -name N -version V -dir <dir> (-cmd "python3 -I main.py" | -arg python3 -arg -I -arg main.py) -out <bundle.tar.gz>
  fleet program sign -key <private key file> -name N -version V -platform P -in <bundle.tar.gz>
  fleet program upload -url <fleet url> -token <admin token> -name N -version V -platform P -sig <signature or @file> -in <bundle.tar.gz>

-cmd is split on spaces; use -arg once per argument when one holds a space. -platform is os-arch, or any for an
interpreted program.`

func programCommand(args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		fmt.Fprintln(stderr, programUsage)
		return 2
	}
	var err error
	switch args[0] {
	case "pack":
		err = pack(args[1:], stdout)
	case "sign":
		err = signProgram(args[1:], stdout)
	case "upload":
		err = uploadProgram(args[1:], stdout)
	default:
		fmt.Fprintln(stderr, programUsage)
		return 2
	}
	if errors.Is(err, flag.ErrHelp) {
		return 2
	}
	if err != nil {
		fmt.Fprintln(stderr, "fleet program "+args[0]+":", err)
		return 1
	}
	return 0
}

func programFlags(name string) *flag.FlagSet {
	return flag.NewFlagSet("fleet program "+name, flag.ContinueOnError)
}

type argList []string

func (a *argList) String() string     { return strings.Join(*a, " ") }
func (a *argList) Set(v string) error { *a = append(*a, v); return nil }

func pack(args []string, stdout io.Writer) error {
	fs := programFlags("pack")
	name := fs.String("name", "", "program name, e.g. so2-sensor")
	version := fs.String("version", "", "release version, e.g. 1.0.0")
	dir := fs.String("dir", "", "the directory holding the program's files")
	cmd := fs.String("cmd", "", "the command that starts it, split on spaces")
	var argv argList
	fs.Var(&argv, "arg", "one argument of the command (repeat it; instead of -cmd)")
	out := fs.String("out", "", "the bundle to write (created, never overwritten)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *dir == "" || *out == "" {
		return errors.New("-dir and -out are required")
	}
	if (*cmd == "") == (len(argv) == 0) {
		return errors.New("give the command with -cmd or with -arg, not both")
	}
	command := []string(argv)
	if *cmd != "" {
		command = strings.Fields(*cmd)
	}
	b, err := release.Pack(*dir, release.Manifest{Name: *name, Version: *version, Command: command})
	if err != nil {
		return err
	}
	f, err := os.OpenFile(*out, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	fmt.Fprintln(stdout, *out)
	return nil
}

func signProgram(args []string, stdout io.Writer) error {
	fs := programFlags("sign")
	keyFile := fs.String("key", "", "private key file")
	name := fs.String("name", "", "program name")
	version := fs.String("version", "", "release version")
	platform := fs.String("platform", "", "os-arch, or any")
	in := fs.String("in", "", "the bundle")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *keyFile == "" || *in == "" {
		return errors.New("-key and -in are required")
	}
	if err := release.CheckProgram(*name, *version, *platform); err != nil {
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
	fmt.Fprintln(stdout, release.SignProgram(key, *name, *version, *platform, sum))
	return nil
}

func uploadProgram(args []string, stdout io.Writer) error {
	fs := programFlags("upload")
	base := fs.String("url", "", "the fleet service, e.g. https://platform.example/api/fleet")
	token := fs.String("token", "", "an admin token")
	name := fs.String("name", "", "program name")
	version := fs.String("version", "", "release version")
	platform := fs.String("platform", "", "os-arch, or any")
	sig := fs.String("sig", "", "the signature, or @file holding it")
	in := fs.String("in", "", "the bundle")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *base == "" || *token == "" || *sig == "" || *in == "" {
		return errors.New("-url, -token, -sig and -in are required")
	}
	if err := release.CheckProgram(*name, *version, *platform); err != nil {
		return err
	}
	signature, err := readSignature(*sig)
	if err != nil {
		return err
	}
	return post(strings.TrimRight(*base, "/")+"/v1/programs/"+url.PathEscape(*name)+"/releases", *token, *in, "application/gzip",
		map[string]string{"X-Release-Version": *version, "X-Release-Platform": *platform, "X-Release-Signature": signature}, stdout)
}
