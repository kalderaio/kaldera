package registry

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/uploads"
)

// Upload rules. Each kind has its own size limit and its own accepted types.
type kindRule struct {
	maxBytes int64
	types    []string
}

var attachmentRules = map[string]kindRule{
	"photo":    {maxBytes: 25 << 20, types: []string{"image/jpeg", "image/png"}},
	"video":    {maxBytes: 2 << 30, types: []string{"video/mp4"}},
	"survey":   {maxBytes: 500 << 20, types: []string{"text/csv", "application/json", "application/pdf", "application/octet-stream"}},
	"document": {maxBytes: 100 << 20, types: []string{"application/pdf", "text/plain", "text/csv"}},
}

// ErrUnsupported is returned for an upload the rules do not accept.
var ErrUnsupported = uploads.ErrUnsupported

type AttachmentInput struct {
	ObjectType string
	ObjectID   string
	Kind       string
	Filename   string
	// ContentType is what the client declares. The bytes are checked against it, not trusted.
	ContentType string
	CapturedAt  *time.Time
	// AllowUnsanitisedVideo lets video through without metadata removal. Off by default.
	AllowUnsanitisedVideo bool
}

// AddAttachment stores a file, content-addressed by its SHA-256, and links it to an object.
// Photos are sanitised before hashing, so the stored bytes never carry location or camera metadata.
func (s *Store) AddAttachment(actor string, in AttachmentInput, body io.Reader) (wire.Attachment, error) {
	rule, ok := attachmentRules[in.Kind]
	if !ok {
		return wire.Attachment{}, bad("attachment kind must be photo, video, survey or document")
	}
	if !objectTypes[in.ObjectType] {
		return wire.Attachment{}, bad("unknown object type %q", in.ObjectType)
	}
	ct := strings.ToLower(strings.TrimSpace(strings.Split(in.ContentType, ";")[0]))
	if !contains(rule.types, ct) {
		return wire.Attachment{}, fmt.Errorf("%w: %s is not accepted for %s uploads", ErrUnsupported, ct, in.Kind)
	}
	if in.Kind == "video" && !in.AllowUnsanitisedVideo {
		return wire.Attachment{}, fmt.Errorf("%w: video metadata removal is not available yet; uploads are refused by default", ErrUnsupported)
	}
	if strings.ContainsAny(in.Filename, `/\`) || in.Filename == "" {
		return wire.Attachment{}, bad("a plain file name is required")
	}

	// Read up to the limit. Images are small enough to sanitise in memory; other files are streamed to disk.
	raw, err := io.ReadAll(io.LimitReader(body, rule.maxBytes+1))
	if err != nil {
		return wire.Attachment{}, err
	}
	if int64(len(raw)) > rule.maxBytes {
		return wire.Attachment{}, fmt.Errorf("%w: the file is larger than %d MB for %s uploads", ErrUnsupported, rule.maxBytes>>20, in.Kind)
	}
	stripped := false
	if in.Kind == "photo" {
		if err := uploads.CheckMagic(raw, ct); err != nil {
			return wire.Attachment{}, err
		}
		raw, err = uploads.Strip(raw, ct)
		if err != nil {
			return wire.Attachment{}, fmt.Errorf("%w: %v", ErrUnsupported, err)
		}
		stripped = true
	} else {
		if err := uploads.CheckMagic(raw, ct); err != nil {
			return wire.Attachment{}, err
		}
	}

	sum := sha256Hex(raw)
	// The content goes in first: an attachment record never points at content that is not stored. Content
	// whose record then fails to commit is an orphan, harmless, and found by hash if it is uploaded again.
	pctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	err = s.blobs.Put(pctx, sum, raw, ct)
	cancel()
	if err != nil {
		return wire.Attachment{}, fmt.Errorf("store content: %w", err)
	}

	att := wire.Attachment{
		ID: newID("att"), ObjectType: in.ObjectType, ObjectID: in.ObjectID, Kind: in.Kind, Filename: in.Filename,
		ContentType: ct, Size: int64(len(raw)), SHA256: sum, CapturedAt: in.CapturedAt, Uploader: actor,
		MetadataStripped: stripped,
	}
	_, err = s.mutate(actor, in.ObjectType, in.ObjectID, "attachment", in.Kind, func(d *wire.NetworkDocument) (string, error) {
		if !objectExists(d, in.ObjectType, in.ObjectID) {
			return "", ErrNotFound
		}
		att.Uploaded = s.now().UTC()
		att.Classification = classificationOf(d, in.ObjectType, in.ObjectID)
		d.Attachments = append(d.Attachments, att)
		return fmt.Sprintf("%s attached: %s", capitalise(in.Kind), in.Filename), nil
	})
	return att, err
}

func (s *Store) Attachment(id string) (wire.Attachment, error) {
	snap, err := s.Snapshot()
	if err != nil {
		return wire.Attachment{}, err
	}
	for _, a := range snap.Attachments {
		if a.ID == id {
			return a, nil
		}
	}
	return wire.Attachment{}, ErrNotFound
}

// OpenBlob streams an attachment's content. The caller checks access first.
func (s *Store) OpenBlob(ctx context.Context, sha string) (io.ReadCloser, error) {
	return s.blobs.Open(ctx, sha)
}

func writeFileAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o640); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	return nil
}

// classificationOf returns the classification of the object an attachment belongs to.
func classificationOf(d *wire.NetworkDocument, typ, id string) wire.Classification {
	if typ == "site" {
		if s := findSite(d, id); s != nil {
			return s.Classification
		}
	}
	return wire.ClassInternal
}

func sha256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func capitalise(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}
