package release

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// ManifestFile is the manifest's name at the root of a program bundle.
const ManifestFile = "kaldera-program.json"

// Manifest is part of the signed bytes, so the command a station runs is the one the release key signed; the
// platform can choose which signed release runs, never what it executes.
type Manifest struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	// Command is run in the unpacked directory: ["./so2-sensor"] for a binary, ["python3", "-I", "main.py"] for a script.
	Command []string `json:"command"`
}

func (m Manifest) Check() error {
	if err := CheckProgram(m.Name, m.Version, "any"); err != nil {
		return err
	}
	if len(m.Command) == 0 || m.Command[0] == "" {
		return errors.New("release: the manifest has no command")
	}
	return nil
}

// Pack makes a bundle (.tar.gz) of dir's regular files with the manifest at its root.
func Pack(dir string, m Manifest) ([]byte, error) {
	if err := m.Check(); err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	mb, _ := json.MarshalIndent(m, "", "  ")
	if err := tw.WriteHeader(&tar.Header{Name: ManifestFile, Mode: 0o644, Size: int64(len(mb)), Typeflag: tar.TypeReg}); err != nil {
		return nil, err
	}
	if _, err := tw.Write(mb); err != nil {
		return nil, err
	}
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() || rel == ManifestFile {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("release: %s is not a regular file", rel)
		}
		if err := tw.WriteHeader(&tar.Header{Name: rel, Mode: int64(info.Mode().Perm()), Size: info.Size(), Typeflag: tar.TypeReg}); err != nil {
			return err
		}
		f, err := os.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		_, err = io.Copy(tw, f)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// Unpack extracts a bundle into dest, which must not exist yet, and returns its manifest. Only regular files and
// directories are accepted, every path must stay inside dest, and the unpacked size is limited to maxBytes.
func Unpack(r io.Reader, dest string, maxBytes int64) (Manifest, error) {
	var m Manifest
	gz, err := gzip.NewReader(r)
	if err != nil {
		return m, fmt.Errorf("release: not a bundle: %w", err)
	}
	if err := os.Mkdir(dest, 0o750); err != nil {
		return m, err
	}
	tr := tar.NewReader(gz)
	var total int64
	haveManifest := false
	for {
		h, err := tr.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return m, fmt.Errorf("release: bad bundle: %w", err)
		}
		name := path.Clean(h.Name)
		if path.IsAbs(name) || name == ".." || strings.HasPrefix(name, "../") || strings.Contains(name, "\\") {
			return m, fmt.Errorf("release: %q leaves the bundle", h.Name)
		}
		target := filepath.Join(dest, filepath.FromSlash(name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o750); err != nil {
				return m, err
			}
			continue
		case tar.TypeReg:
		default:
			return m, fmt.Errorf("release: %q is not a regular file", h.Name)
		}
		total += h.Size
		if total > maxBytes {
			return m, fmt.Errorf("release: bundle larger than %d bytes unpacked", maxBytes)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
			return m, err
		}
		mode := os.FileMode(0o640)
		if h.Mode&0o111 != 0 {
			mode = 0o750
		}
		f, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if err != nil {
			return m, err
		}
		if _, err := io.Copy(f, io.LimitReader(tr, h.Size)); err != nil {
			f.Close()
			return m, err
		}
		if err := f.Close(); err != nil {
			return m, err
		}
		if name == ManifestFile {
			haveManifest = true
		}
	}
	if !haveManifest {
		return m, errors.New("release: the bundle has no manifest")
	}
	b, err := os.ReadFile(filepath.Join(dest, ManifestFile))
	if err != nil {
		return m, err
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return m, fmt.Errorf("release: bad manifest: %w", err)
	}
	return m, m.Check()
}
