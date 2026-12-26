// Package uploads checks the files people upload and removes what a photo's metadata gives away.
package uploads

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
)

// ErrUnsupported is returned for an upload the rules do not accept.
var ErrUnsupported = errors.New("unsupported upload")

// CheckMagic confirms the bytes match the declared type. A file that only claims to be a JPEG is refused.
func CheckMagic(b []byte, ct string) error {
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

// Strip removes metadata segments that can carry location or device identity: JPEG EXIF, XMP, IPTC and comments;
// PNG eXIf and text chunks. A JPEG keeps its orientation, without which a phone's photo shows on its side. Image
// pixels are untouched.
func Strip(b []byte, ct string) ([]byte, error) {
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
	if o := ReadExif(b).Orientation; o > 1 {
		out.Write(orientationSegment(o))
	}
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
