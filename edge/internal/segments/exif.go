package segments

import (
	"bytes"
	"encoding/binary"
	"errors"
)

var errNotJPEG = errors.New("segments: not a JPEG")

var thermalSpan = []byte("kal-thermal ")

// StripJPEGMetadata drops APP1/APP13 and comments without re-encoding, so a camera's GPS tags never leave the station.
// A thermal camera's temperature span comment is kept: without it the palette cannot be read back as temperatures.
func StripJPEGMetadata(b []byte) ([]byte, error) {
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		return nil, errNotJPEG
	}
	out := bytes.NewBuffer(make([]byte, 0, len(b)))
	out.Write(b[:2])
	i := 2
	for {
		if i+4 > len(b) || b[i] != 0xFF {
			return nil, errNotJPEG
		}
		marker := b[i+1]
		if marker == 0xFF { // fill byte
			i++
			continue
		}
		if marker == 0xDA || marker == 0xD9 { // start of scan or end of image: the rest is image data
			out.Write(b[i:])
			return out.Bytes(), nil
		}
		n := int(binary.BigEndian.Uint16(b[i+2:]))
		if n < 2 || i+2+n > len(b) {
			return nil, errNotJPEG
		}
		if marker != 0xE1 && marker != 0xED && (marker != 0xFE || bytes.HasPrefix(b[i+4:i+2+n], thermalSpan)) {
			out.Write(b[i : i+2+n])
		}
		i += 2 + n
	}
}
