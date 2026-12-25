package fleet

import (
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/shared/release"
)

// MaxUnpackedBytes bounds a program bundle once unpacked.
const MaxUnpackedBytes = 512 << 20

// AnyPlatform is the platform of an interpreted program's release, which every station can run.
const AnyPlatform = "any"

// ErrBundle means the bundle is not one this program and version may be released as.
var ErrBundle = errors.New("fleet: bad bundle")

type ProgramRelease struct {
	Name       string    `json:"name"`
	Program    string    `json:"program"`
	Version    string    `json:"version"`
	Platform   string    `json:"platform"`
	SHA256     string    `json:"sha256"`
	Size       int64     `json:"size"`
	Signature  string    `json:"signature"`
	URL        string    `json:"url"`
	Command    []string  `json:"command"`
	UploadedAt time.Time `json:"uploaded_at"`
	UploadedBy string    `json:"uploaded_by"`
}

type Program struct {
	Name     string           `json:"name"`
	ID       string           `json:"id"`
	Releases []ProgramRelease `json:"releases"`
	Stations []string         `json:"stations"`
}

func ProgramDownloadPath(name, version, platform string) string {
	return "/v1/programs/" + name + "/releases/" + version + "/" + platform
}

func ProgramBlobKey(name, version, platform string) string {
	return "programs/" + name + "/" + version + "/" + platform
}

func (r ProgramRelease) Wire() *wire.ProgramRelease {
	return &wire.ProgramRelease{Name: r.Program, Version: r.Version, Platform: r.Platform, SHA256: r.SHA256, Size: r.Size,
		Signature: r.Signature, URL: ProgramDownloadPath(r.Program, r.Version, r.Platform)}
}

// ProgramUpload is a bundle read to a temporary file, verified and unpacked once, not yet stored.
type ProgramUpload struct {
	ProgramRelease
	spooled
}

// ReadProgramUpload reads body, verifies the signature over its hash, and unpacks it to check that its manifest
// names this program and version; the caller must Close it. A failed check wraps ErrBundle.
func ReadProgramUpload(keys []ed25519.PublicKey, name, version, platform, signature string, body io.Reader) (*ProgramUpload, error) {
	if err := release.CheckProgram(name, version, platform); err != nil {
		return nil, err
	}
	file, sum, n, err := spool(body)
	if err != nil {
		return nil, err
	}
	u := &ProgramUpload{spooled: spooled{file}}
	if err := release.VerifyProgram(keys, name, version, platform, sum, signature); err != nil {
		u.Close()
		return nil, err
	}
	m, err := unpackCheck(file)
	if err == nil && (m.Name != name || m.Version != version) {
		err = fmt.Errorf("the manifest names %s %s, not %s %s", m.Name, m.Version, name, version)
	}
	if err != nil {
		u.Close()
		return nil, fmt.Errorf("%w: %v", ErrBundle, err)
	}
	u.ProgramRelease = ProgramRelease{Name: programReleaseName(name, version, platform), Program: name, Version: version, Platform: platform, SHA256: sum, Size: n,
		Signature: signature, URL: ProgramDownloadPath(name, version, platform), Command: m.Command}
	return u, nil
}

// unpackCheck unpacks the bundle into a temporary directory, which release.Unpack checks entry by entry, and
// returns its manifest.
func unpackCheck(f *os.File) (release.Manifest, error) {
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return release.Manifest{}, err
	}
	dir, err := os.MkdirTemp("", "bundle-*")
	if err != nil {
		return release.Manifest{}, err
	}
	defer os.RemoveAll(dir)
	return release.Unpack(f, filepath.Join(dir, "b"), MaxUnpackedBytes)
}

// pickProgram returns the release for a station's platform: the exact one, else the one for any platform.
func pickProgram(rels map[string]ProgramRelease, platform string) (ProgramRelease, bool) {
	if r, ok := rels[platform]; ok && platform != "" {
		return r, true
	}
	r, ok := rels[AnyPlatform]
	return r, ok
}

// programBuilds maps platform to the release of name and version.
func programBuilds(rels []ProgramRelease, name, version string) map[string]ProgramRelease {
	out := map[string]ProgramRelease{}
	for _, r := range rels {
		if r.Program == name && r.Version == version {
			out[r.Platform] = r
		}
	}
	return out
}

func sortProgramReleases(rs []ProgramRelease) {
	sort.SliceStable(rs, func(i, j int) bool {
		if rs[i].Program != rs[j].Program {
			return rs[i].Program < rs[j].Program
		}
		if !rs[i].UploadedAt.Equal(rs[j].UploadedAt) {
			return rs[i].UploadedAt.After(rs[j].UploadedAt)
		}
		if rs[i].Version != rs[j].Version {
			return rs[i].Version > rs[j].Version
		}
		return rs[i].Platform < rs[j].Platform
	})
}

// desiredProgram is the station's desired spec of the program, if it is assigned.
func desiredProgram(row StationStatus, name string) (wire.ProgramSpec, bool) {
	for _, p := range row.DesiredPrograms {
		if p.Name == name {
			return p, true
		}
	}
	return wire.ProgramSpec{}, false
}
