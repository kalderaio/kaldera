package uploads

import (
	"bytes"
	"encoding/binary"
	"strings"
	"time"
)

// Exif is what is read from a JPEG before its metadata is removed.
type Exif struct {
	Orientation int    // 1 to 8; 0 when not given
	Taken       string // "2006:01:02 15:04:05", the camera's clock
	Offset      string // "+07:00"; empty when the camera does not record it
}

// Time is when the photo was taken, with a clock that names no zone read in loc.
func (e Exif) Time(loc *time.Location) (time.Time, bool) {
	if e.Offset != "" {
		if t, err := time.Parse("2006:01:02 15:04:05-07:00", e.Taken+strings.Replace(e.Offset, "Z", "+00:00", 1)); err == nil {
			return t.UTC(), true
		}
	}
	t, err := time.ParseInLocation("2006:01:02 15:04:05", e.Taken, loc)
	return t.UTC(), err == nil
}

const (
	tagOrientation = 0x0112
	tagExifIFD     = 0x8769
	tagTaken       = 0x9003
	tagOffset      = 0x9011
)

var exifHeader = []byte("Exif\x00\x00")

// ReadExif reads a JPEG's EXIF segment; anything malformed reads as absent.
func ReadExif(b []byte) Exif {
	for i := 2; i+4 <= len(b) && b[i] == 0xFF; {
		marker, n := b[i+1], int(binary.BigEndian.Uint16(b[i+2:]))
		if marker == 0xFF {
			i++
			continue
		}
		if marker == 0xDA || n < 2 || i+2+n > len(b) {
			break
		}
		if seg := b[i+4 : i+2+n]; marker == 0xE1 && bytes.HasPrefix(seg, exifHeader) {
			return readTIFF(seg[len(exifHeader):])
		}
		i += 2 + n
	}
	return Exif{}
}

func readTIFF(b []byte) Exif {
	var out Exif
	if len(b) < 8 {
		return out
	}
	var bo binary.ByteOrder = binary.BigEndian
	if string(b[:2]) == "II" {
		bo = binary.LittleEndian
	}
	text := func(count, at uint32) string {
		if count > 64 || uint64(at)+uint64(count) > uint64(len(b)) {
			return ""
		}
		return strings.TrimRight(string(b[at:at+count]), "\x00 ")
	}
	ifd := func(at uint32, entry func(tag uint16, count, value uint32, raw []byte)) {
		if uint64(at)+2 > uint64(len(b)) {
			return
		}
		n := int(bo.Uint16(b[at:]))
		for i := range n {
			e := int(at) + 2 + i*12
			if e+12 > len(b) {
				return
			}
			entry(bo.Uint16(b[e:]), bo.Uint32(b[e+4:]), bo.Uint32(b[e+8:]), b[e+8:e+12])
		}
	}
	var sub uint32
	ifd(bo.Uint32(b[4:]), func(tag uint16, _, value uint32, raw []byte) {
		switch tag {
		case tagOrientation:
			if o := int(bo.Uint16(raw)); o >= 1 && o <= 8 {
				out.Orientation = o
			}
		case tagExifIFD:
			sub = value
		}
	})
	if sub != 0 {
		ifd(sub, func(tag uint16, count, value uint32, _ []byte) {
			switch tag {
			case tagTaken:
				out.Taken = text(count, value)
			case tagOffset:
				out.Offset = text(count, value)
			}
		})
	}
	return out
}

// orientationSegment is an EXIF segment holding the orientation alone.
func orientationSegment(o int) []byte {
	return []byte{0xFF, 0xE1, 0, 34, 'E', 'x', 'i', 'f', 0, 0, 'M', 'M', 0, 42, 0, 0, 0, 8,
		0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, byte(o), 0, 0, 0, 0, 0, 0}
}
