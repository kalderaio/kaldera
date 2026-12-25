package registry

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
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
var ErrUnsupported = errors.New("unsupported upload")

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
		if err := checkMagic(raw, ct); err != nil {
			return wire.Attachment{}, err
		}
		raw, err = sanitiseImage(raw, ct)
		if err != nil {
			return wire.Attachment{}, fmt.Errorf("%w: %v", ErrUnsupported, err)
		}
		stripped = true
	} else {
		if err := checkMagic(raw, ct); err != nil {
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

// checkMagic confirms the bytes match the declared type. A file that only claims to be a JPEG is refused.
func checkMagic(b []byte, ct string) error {
	ok := false
	switch ct {
	case "image/jpeg":
		ok = len(b) > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF
	case "image/png":
		ok = bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n"))
	case "video/mp4":
		ok = len(b) > 12 && string(b[4:8]) == "ftyp"
	case "application/pdf":
		ok = bytes.HasPrefix(b, []byte("%PDF-"))
	case "text/csv", "text/plain", "application/json":
		ok = !bytes.ContainsRune(b[:min(len(b), 4096)], 0)
	case "application/octet-stream":
		ok = true
	}
	if !ok {
		return fmt.Errorf("%w: the file content does not match %s", ErrUnsupported, ct)
	}
	return nil
}

// sanitiseImage removes metadata segments that can carry location or device identity:
// JPEG EXIF, XMP, IPTC and comments; PNG eXIf and text chunks. Image pixels are untouched.
func sanitiseImage(b []byte, ct string) ([]byte, error) {
	switch ct {
	case "image/jpeg":
		return stripJPEG(b)
	case "image/png":
		return stripPNG(b)
	}
	return nil, fmt.Errorf("no sanitiser for %s", ct)
}

func stripJPEG(b []byte) ([]byte, error) {
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		return nil, errors.New("not a JPEG")
	}
	out := bytes.NewBuffer(make([]byte, 0, len(b)))
	out.Write(b[:2])
	i := 2
	for i < len(b) {
		if b[i] != 0xFF {
			return nil, errors.New("malformed JPEG marker")
		}
		for i < len(b) && b[i] == 0xFF { // fill bytes
			i++
		}
		if i >= len(b) {
			break
		}
		marker := b[i]
		i++
		if marker == 0xD9 { // end of image
			out.Write([]byte{0xFF, 0xD9})
			break
		}
		if marker == 0xDA { // start of scan: entropy-coded data runs to the end, copy it unchanged
			out.Write([]byte{0xFF, 0xDA})
			out.Write(b[i:])
			return out.Bytes(), nil
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) { // standalone markers, no length
			out.Write([]byte{0xFF, marker})
			continue
		}
		if i+2 > len(b) {
			return nil, errors.New("truncated JPEG segment")
		}
		n := int(binary.BigEndian.Uint16(b[i : i+2]))
		if n < 2 || i+n > len(b) {
			return nil, errors.New("bad JPEG segment length")
		}
		drop := marker == 0xE1 || marker == 0xED || marker == 0xEC || marker == 0xFE // EXIF/XMP, IPTC, Ducky, comment
		if !drop {
			out.Write([]byte{0xFF, marker})
			out.Write(b[i : i+n])
		}
		i += n
	}
	return out.Bytes(), nil
}

func stripPNG(b []byte) ([]byte, error) {
	sig := []byte("\x89PNG\r\n\x1a\n")
	if !bytes.HasPrefix(b, sig) {
		return nil, errors.New("not a PNG")
	}
	out := bytes.NewBuffer(make([]byte, 0, len(b)))
	out.Write(sig)
	i := len(sig)
	for i+8 <= len(b) {
		n := int(binary.BigEndian.Uint32(b[i : i+4]))
		typ := string(b[i+4 : i+8])
		end := i + 12 + n // length, type, data, crc
		if n < 0 || end > len(b) {
			return nil, errors.New("truncated PNG chunk")
		}
		switch typ {
		case "eXIf", "tEXt", "zTXt", "iTXt", "tIME":
			// dropped
		default:
			out.Write(b[i:end])
		}
		i = end
		if typ == "IEND" {
			break
		}
	}
	return out.Bytes(), nil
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
