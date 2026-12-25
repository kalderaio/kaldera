package mseed3

import (
	"encoding/binary"
	"fmt"
	"strings"
	"time"
)

// EncodingInt16 is 16-bit integers, which 2.4 records may carry. It is read here but not written.
const EncodingInt16 = 1

const (
	v2FixedLen      = 48
	v2MaxBlockettes = 64
)

// V2Header is the fixed section of a miniSEED 2.4 record and what its blockettes 1000/1001 add.
type V2Header struct {
	Seq                                 string    // the 6-character sequence field, as is
	Quality                             byte      // D, R, Q or M
	Network, Station, Location, Channel string    // trimmed of spaces
	Start                               time.Time // with the time correction unless already applied, and blockette 1001 µs
	SampleRate                          float64   // 0 when the rate factor is 0
	NumSamples                          int
	Encoding                            byte
	BigEndian                           bool // word order of the data, from blockette 1000
	RecordLength                        int
	DataOffset                          int
	Flags                               byte // the miniSEED 3 flags the 2.4 activity, I/O and quality flags map to
}

// ParseV2Header reads a miniSEED 2.4 header and its blockettes 1000 and 1001 without decoding data.
// The header is big-endian; a record whose year only makes sense little-endian is read little-endian, as libmseed does.
func ParseV2Header(buf []byte) (V2Header, error) {
	var h V2Header
	if len(buf) < v2FixedLen {
		return h, ErrShort
	}
	for _, c := range buf[0:6] {
		if (c < '0' || c > '9') && c != ' ' && c != 0 {
			return h, fmt.Errorf("%w: not a miniSEED 2.4 record (sequence number)", ErrInvalid)
		}
	}
	switch buf[6] {
	case 'D', 'R', 'Q', 'M':
	default:
		return h, fmt.Errorf("%w: not a miniSEED 2.4 record (quality %q)", ErrInvalid, buf[6])
	}
	var bo binary.ByteOrder = binary.BigEndian
	if y := bo.Uint16(buf[20:]); y < 1900 || y > 2100 {
		bo = binary.LittleEndian
		if y := bo.Uint16(buf[20:]); y < 1900 || y > 2100 {
			return h, fmt.Errorf("%w: year %d", ErrInvalid, binary.BigEndian.Uint16(buf[20:]))
		}
	}

	h.Seq = string(buf[0:6])
	h.Quality = buf[6]
	h.Station = strings.TrimSpace(string(buf[8:13]))
	h.Location = strings.TrimSpace(string(buf[13:15]))
	h.Channel = strings.TrimSpace(string(buf[15:18]))
	h.Network = strings.TrimSpace(string(buf[18:20]))
	if len(h.Channel) != 3 {
		return h, fmt.Errorf("%w: channel %q", ErrInvalid, h.Channel)
	}

	year, doy := int(bo.Uint16(buf[20:])), int(bo.Uint16(buf[22:]))
	frac := int(bo.Uint16(buf[28:]))
	if doy < 1 || doy > 366 || buf[24] > 23 || buf[25] > 59 || buf[26] > 60 || frac > 9999 {
		return h, fmt.Errorf("%w: start time fields", ErrInvalid)
	}
	start := time.Date(year, 1, 1, int(buf[24]), int(buf[25]), int(buf[26]), frac*100000, time.UTC).AddDate(0, 0, doy-1)
	if buf[36]&0x02 == 0 {
		start = start.Add(time.Duration(int32(bo.Uint32(buf[40:]))) * 100 * time.Microsecond)
	}

	h.NumSamples = int(bo.Uint16(buf[30:]))
	h.SampleRate = v2RateValue(int16(bo.Uint16(buf[32:])), int16(bo.Uint16(buf[34:])))
	if buf[36]&0x01 != 0 {
		h.Flags |= FlagCalibration
	}
	if buf[37]&0x20 != 0 {
		h.Flags |= FlagClockLocked
	}
	if buf[38]&0x80 != 0 {
		h.Flags |= FlagTimeQuestionable
	}
	h.DataOffset = int(bo.Uint16(buf[44:]))

	var b1000, b1001 = -1, -1
	off := int(bo.Uint16(buf[46:]))
	for i := 0; off != 0; i++ {
		if i == v2MaxBlockettes || off < v2FixedLen || off+4 > len(buf) {
			return h, fmt.Errorf("%w: blockette at byte %d", ErrInvalid, off)
		}
		switch bo.Uint16(buf[off:]) {
		case 1000:
			if b1000 < 0 {
				b1000 = off
			}
		case 1001:
			if b1001 < 0 {
				b1001 = off
			}
		}
		off = int(bo.Uint16(buf[off+2:]))
	}
	if b1000 < 0 {
		return h, fmt.Errorf("%w: no blockette 1000", ErrInvalid)
	}
	if b1000+8 > len(buf) {
		return h, ErrShort
	}
	h.Encoding = buf[b1000+4]
	h.BigEndian = buf[b1000+5] != 0
	exp := buf[b1000+6]
	if exp < 7 || exp > 16 {
		return h, fmt.Errorf("%w: record length 2^%d", ErrInvalid, exp)
	}
	h.RecordLength = 1 << exp
	if h.RecordLength > len(buf) {
		return h, ErrShort
	}
	if b1000+8 > h.RecordLength {
		return h, fmt.Errorf("%w: blockette 1000 outside the record", ErrInvalid)
	}
	if b1001 >= 0 {
		if b1001+8 > h.RecordLength {
			return h, fmt.Errorf("%w: blockette 1001 outside the record", ErrInvalid)
		}
		start = start.Add(time.Duration(int8(buf[b1001+5])) * time.Microsecond)
	}
	h.Start = start

	if h.NumSamples > 0 {
		if h.DataOffset < v2FixedLen || h.DataOffset >= h.RecordLength {
			return h, fmt.Errorf("%w: data offset %d in a %d-byte record", ErrInvalid, h.DataOffset, h.RecordLength)
		}
		if c, known := v2Capacity(h.Encoding, h.RecordLength-h.DataOffset); known && h.NumSamples > c {
			return h, fmt.Errorf("%w: %d samples do not fit in %d data bytes", ErrInvalid, h.NumSamples, h.RecordLength-h.DataOffset)
		}
	}
	return h, nil
}

// DecodeV2 decodes the first miniSEED 2.4 record in buf into a miniSEED 3 record and returns it with its length in bytes.
// The SEED quality code becomes the publication version (D 1, R 2, Q 3, M 4), as libmseed maps it.
func DecodeV2(buf []byte) (*Record, int, error) {
	h, err := ParseV2Header(buf)
	if err != nil {
		return nil, 0, err
	}
	sid, err := SID(h.Network, h.Station, h.Location, h.Channel)
	if err != nil {
		return nil, 0, fmt.Errorf("%w: %v", ErrInvalid, err)
	}
	r := &Record{
		SID:        sid,
		Start:      h.Start,
		SampleRate: h.SampleRate,
		Flags:      h.Flags,
		PubVersion: byte(strings.IndexByte("DRQM", h.Quality) + 1),
		Encoding:   h.Encoding,
	}
	var data []byte
	if h.NumSamples > 0 {
		data = buf[h.DataOffset:h.RecordLength]
	}
	var bo binary.ByteOrder = binary.LittleEndian
	if h.BigEndian {
		bo = binary.BigEndian
	}
	n := h.NumSamples
	switch h.Encoding {
	case EncodingText:
		r.SampleRate = 0
		r.Text = append([]byte{}, data[:n]...)
	case EncodingInt16:
		r.Samples = make([]int32, n)
		for i := range r.Samples {
			r.Samples[i] = int32(int16(bo.Uint16(data[2*i:])))
		}
	case EncodingInt32:
		r.Samples = make([]int32, n)
		for i := range r.Samples {
			r.Samples[i] = int32(bo.Uint32(data[4*i:]))
		}
	case EncodingSteim1, EncodingSteim2:
		if n == 0 {
			break
		}
		frames := data[:len(data)/steimFrameBytes*steimFrameBytes]
		if !h.BigEndian {
			frames = append([]byte{}, frames...)
			for i := 0; i < len(frames); i += 4 {
				binary.BigEndian.PutUint32(frames[i:], binary.LittleEndian.Uint32(frames[i:]))
			}
		}
		if r.Samples, err = decodeSteim(frames, n, h.Encoding == EncodingSteim2); err != nil {
			return nil, 0, err
		}
	default:
		return nil, 0, fmt.Errorf("%w: %d", ErrEncoding, h.Encoding)
	}
	return r, h.RecordLength, nil
}

// v2RateValue applies the SEED rules: a negative factor is a period, a negative multiplier divides.
func v2RateValue(factor, mult int16) float64 {
	f, m := float64(factor), float64(mult)
	if factor == 0 || mult == 0 {
		return 0
	}
	switch {
	case f > 0 && m > 0:
		return f * m
	case f > 0:
		return -f / m
	case m > 0:
		return -m / f
	default:
		return 1 / (f * m)
	}
}

// v2Capacity is how many samples n data bytes can hold in an encoding, and false for encodings not read here.
func v2Capacity(enc byte, n int) (int, bool) {
	words := n/steimFrameBytes*(steimWordsPerFrame-1) - 2 // less X0 and Xn
	switch enc {
	case EncodingText:
		return n, true
	case EncodingInt16:
		return n / 2, true
	case EncodingInt32:
		return n / 4, true
	case EncodingSteim1:
		return max(words*4, 0), true
	case EncodingSteim2:
		return max(words*7, 0), true
	}
	return 0, false
}
