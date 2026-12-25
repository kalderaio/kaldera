// Package mseed3 encodes and decodes miniSEED 3 records (FDSN, 2023).
//
// Fixed header, 40 bytes, little-endian:
//
//	0   "MS"            2  format version (3)   3  flags
//	4   nanosecond u32  8  year u16             10 day of year u16
//	12  hour            13 minute               14 second               15 encoding
//	16  sample rate f64 (positive: Hz; negative: period in seconds)
//	24  sample count u32                        28 CRC-32C u32
//	32  publication version                     33 source identifier length
//	34  extra header length u16                 36 data length u32
//	40  source identifier, extra headers (JSON), data
//
// The CRC is CRC-32C (Castagnoli) over the whole record with the CRC field set to zero.
// Supported encodings: 3 (32-bit integers, little-endian), 10 (Steim-1, decode only) and 11 (Steim-2).
// Steim frames are big-endian in every miniSEED version.
//
// The layout was checked byte for byte against records written by libmseed 3 (pymseed); the vectors in
// testdata come from scripts/test/conformance/gen_mseed3_vectors.py.
package mseed3

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"math"
	"time"
)

// Encodings.
const (
	EncodingText   = 0
	EncodingInt32  = 3
	EncodingSteim1 = 10
	EncodingSteim2 = 11
)

// Flags (fixed header byte 3).
const (
	FlagCalibration       = 1 << 0
	FlagTimeQuestionable  = 1 << 1
	FlagClockLocked       = 1 << 2
	headerLen             = 40
	maxSIDLen             = 255
	maxExtraLen           = math.MaxUint16
	MaxSamplesPerRecord   = 1 << 20
	steimFrameBytes       = 64
	steimWordsPerFrame    = 16
	steimMaxDiff30        = 1<<29 - 1
	steimMinDiff30        = -(1 << 29)
	defaultPubVersion     = 1
	nanosPerSecond        = int64(time.Second)
	maxRecordLenForDecode = 16 << 20
)

var castagnoli = crc32.MakeTable(crc32.Castagnoli)

// Errors.
var (
	ErrShort    = errors.New("mseed3: record shorter than its header says")
	ErrMagic    = errors.New("mseed3: not a miniSEED 3 record")
	ErrCRC      = errors.New("mseed3: CRC mismatch")
	ErrEncoding = errors.New("mseed3: unsupported encoding")
	ErrSteim    = errors.New("mseed3: Steim data inconsistent")
	ErrInvalid  = errors.New("mseed3: invalid record")
)

// Record is one miniSEED 3 record with integer samples.
type Record struct {
	SID        string // FDSN Source Identifier, e.g. FDSN:XX_STN01_00_H_H_Z
	Start      time.Time
	SampleRate float64 // Hz
	Flags      byte
	PubVersion byte
	Encoding   byte
	Extra      []byte // JSON extra headers, or nil
	Samples    []int32
	Text       []byte // payload of a text record (Encoding 0); its sample rate is 0
	CRC        uint32 // set by Encode and Decode
}

// End is the time of the last sample.
func (r *Record) End() time.Time {
	if r.SampleRate <= 0 || len(r.Samples) < 2 {
		return r.Start
	}
	return r.Start.Add(SampleOffset(len(r.Samples)-1, r.SampleRate))
}

// SampleOffset is the time from the first sample to sample i, rounded to the nanosecond.
func SampleOffset(i int, rate float64) time.Duration {
	return time.Duration(math.Round(float64(i) / rate * float64(time.Second)))
}

// Encode serialises r. With Encoding 0 it uses Steim-2 and falls back to 32-bit integers when a difference
// does not fit in 30 bits. It sets r.Encoding and r.CRC to what was written.
func Encode(r *Record) ([]byte, error) {
	if len(r.SID) == 0 || len(r.SID) > maxSIDLen {
		return nil, fmt.Errorf("%w: source identifier length %d", ErrInvalid, len(r.SID))
	}
	if len(r.Extra) > maxExtraLen {
		return nil, fmt.Errorf("%w: extra headers too long", ErrInvalid)
	}
	text := r.Encoding == EncodingText && r.Text != nil
	if text {
		if len(r.Samples) != 0 || r.SampleRate != 0 || len(r.Text) == 0 || len(r.Text) > MaxSamplesPerRecord {
			return nil, fmt.Errorf("%w: a text record has text, no samples and sample rate 0", ErrInvalid)
		}
	} else {
		if len(r.Samples) == 0 || len(r.Samples) > MaxSamplesPerRecord {
			return nil, fmt.Errorf("%w: %d samples", ErrInvalid, len(r.Samples))
		}
		if !(r.SampleRate > 0) || math.IsInf(r.SampleRate, 0) {
			return nil, fmt.Errorf("%w: sample rate %v", ErrInvalid, r.SampleRate)
		}
	}
	t := r.Start.UTC()
	if t.Year() < 1 || t.Year() > 9999 {
		return nil, fmt.Errorf("%w: start %s", ErrInvalid, t)
	}

	var data []byte
	enc := r.Encoding
	if enc == 0 && !text {
		enc = EncodingSteim2
	}
	nsamples := len(r.Samples)
	switch enc {
	case EncodingText:
		data = r.Text
		nsamples = len(r.Text)
	case EncodingSteim2:
		var ok bool
		data, ok = encodeSteim2(r.Samples)
		if !ok {
			enc = EncodingInt32
			data = encodeInt32(r.Samples)
		}
	case EncodingInt32:
		data = encodeInt32(r.Samples)
	default:
		return nil, fmt.Errorf("%w: cannot encode %d", ErrEncoding, enc)
	}
	pub := r.PubVersion
	if pub == 0 {
		pub = defaultPubVersion
	}

	out := make([]byte, headerLen+len(r.SID)+len(r.Extra)+len(data))
	out[0], out[1], out[2], out[3] = 'M', 'S', 3, r.Flags
	binary.LittleEndian.PutUint32(out[4:], uint32(t.Nanosecond()))
	binary.LittleEndian.PutUint16(out[8:], uint16(t.Year()))
	binary.LittleEndian.PutUint16(out[10:], uint16(t.YearDay()))
	out[12], out[13], out[14] = byte(t.Hour()), byte(t.Minute()), byte(t.Second())
	out[15] = enc
	binary.LittleEndian.PutUint64(out[16:], math.Float64bits(r.SampleRate))
	binary.LittleEndian.PutUint32(out[24:], uint32(nsamples))
	out[32] = pub
	out[33] = byte(len(r.SID))
	binary.LittleEndian.PutUint16(out[34:], uint16(len(r.Extra)))
	binary.LittleEndian.PutUint32(out[36:], uint32(len(data)))
	n := copy(out[headerLen:], r.SID)
	n += copy(out[headerLen+n:], r.Extra)
	copy(out[headerLen+n:], data)
	crc := crc32.Checksum(out, castagnoli) // CRC field is still zero here
	binary.LittleEndian.PutUint32(out[28:], crc)

	r.Encoding, r.CRC, r.PubVersion = enc, crc, pub
	return out, nil
}

// Header is the part of a record that can be read without decoding samples.
type Header struct {
	SID         string
	Start       time.Time
	SampleRate  float64
	Flags       byte
	PubVersion  byte
	Encoding    byte
	SampleCount int
	CRC         uint32
	Length      int // total record length in bytes
	extraOff    int
	extraLen    int
	dataOff     int
	dataLen     int
}

// ParseHeader reads and checks a record's header and CRC. It returns the header of the first record in buf.
func ParseHeader(buf []byte) (Header, error) {
	var h Header
	if len(buf) < headerLen {
		return h, ErrShort
	}
	if buf[0] != 'M' || buf[1] != 'S' || buf[2] != 3 {
		return h, ErrMagic
	}
	sidLen := int(buf[33])
	extraLen := int(binary.LittleEndian.Uint16(buf[34:]))
	dataLen := int(binary.LittleEndian.Uint32(buf[36:]))
	total := headerLen + sidLen + extraLen + dataLen
	if dataLen > maxRecordLenForDecode || total > len(buf) {
		return h, ErrShort
	}
	crc := binary.LittleEndian.Uint32(buf[28:])
	c := crc32.Update(0, castagnoli, buf[:28])
	c = crc32.Update(c, castagnoli, []byte{0, 0, 0, 0})
	c = crc32.Update(c, castagnoli, buf[32:total])
	if c != crc {
		return h, ErrCRC
	}
	year := int(binary.LittleEndian.Uint16(buf[8:]))
	doy := int(binary.LittleEndian.Uint16(buf[10:]))
	ns := int(binary.LittleEndian.Uint32(buf[4:]))
	if doy < 1 || doy > 366 || buf[12] > 23 || buf[13] > 59 || buf[14] > 60 || ns >= int(nanosPerSecond) {
		return h, fmt.Errorf("%w: start time fields", ErrInvalid)
	}
	h.Start = time.Date(year, 1, 1, int(buf[12]), int(buf[13]), int(buf[14]), ns, time.UTC).AddDate(0, 0, doy-1)
	rate := math.Float64frombits(binary.LittleEndian.Uint64(buf[16:]))
	if rate < 0 {
		rate = -1 / rate // a negative value is a period in seconds
	}
	h.SampleRate = rate
	h.Flags = buf[3]
	h.Encoding = buf[15]
	h.SampleCount = int(binary.LittleEndian.Uint32(buf[24:]))
	h.CRC = crc
	h.PubVersion = buf[32]
	h.SID = string(buf[headerLen : headerLen+sidLen])
	h.Length = total
	h.extraOff, h.extraLen = headerLen+sidLen, extraLen
	h.dataOff, h.dataLen = headerLen+sidLen+extraLen, dataLen
	return h, nil
}

// Decode parses the first record in buf, checks its CRC and decodes its samples.
// It returns the record and its length in bytes, so concatenated records can be walked.
func Decode(buf []byte) (*Record, int, error) {
	h, err := ParseHeader(buf)
	if err != nil {
		return nil, 0, err
	}
	if h.SampleCount > MaxSamplesPerRecord {
		return nil, 0, fmt.Errorf("%w: %d samples", ErrInvalid, h.SampleCount)
	}
	data := buf[h.dataOff : h.dataOff+h.dataLen]
	var samples []int32
	var text []byte
	switch h.Encoding {
	case EncodingText:
		if len(data) < h.SampleCount {
			return nil, 0, ErrShort
		}
		text = append([]byte(nil), data[:h.SampleCount]...)
	case EncodingInt32:
		if len(data) < 4*h.SampleCount {
			return nil, 0, ErrShort
		}
		samples = make([]int32, h.SampleCount)
		for i := range samples {
			samples[i] = int32(binary.LittleEndian.Uint32(data[4*i:]))
		}
	case EncodingSteim1, EncodingSteim2:
		samples, err = decodeSteim(data, h.SampleCount, h.Encoding == EncodingSteim2)
		if err != nil {
			return nil, 0, err
		}
	default:
		return nil, 0, fmt.Errorf("%w: %d", ErrEncoding, h.Encoding)
	}
	r := &Record{
		SID:        h.SID,
		Start:      h.Start,
		SampleRate: h.SampleRate,
		Flags:      h.Flags,
		PubVersion: h.PubVersion,
		Encoding:   h.Encoding,
		Samples:    samples,
		Text:       text,
		CRC:        h.CRC,
	}
	if h.extraLen > 0 {
		r.Extra = append([]byte(nil), buf[h.extraOff:h.extraOff+h.extraLen]...)
	}
	return r, h.Length, nil
}

// Split walks concatenated records and returns each one's bytes. It checks every header and CRC.
func Split(buf []byte) ([][]byte, error) {
	var out [][]byte
	for off := 0; off < len(buf); {
		h, err := ParseHeader(buf[off:])
		if err != nil {
			return nil, fmt.Errorf("record at byte %d: %w", off, err)
		}
		out = append(out, buf[off:off+h.Length])
		off += h.Length
	}
	return out, nil
}

func encodeInt32(s []int32) []byte {
	b := make([]byte, 4*len(s))
	for i, v := range s {
		binary.LittleEndian.PutUint32(b[4*i:], uint32(v))
	}
	return b
}

// steim2Packing describes one way to pack differences into a 32-bit word.
type steim2Packing struct {
	n     int    // differences per word
	bits  uint   // bits per difference
	nib   uint32 // 2-bit code in the control word
	dnib  uint32 // 2-bit sub-code in the data word's top bits (ignored for nib 01)
	nodnb bool   // true for the 4x8-bit packing, which has no sub-code
}

// Ordered from most to fewest differences per word: the encoder takes the first that fits.
var steim2Packings = []steim2Packing{
	{n: 7, bits: 4, nib: 3, dnib: 2},
	{n: 6, bits: 5, nib: 3, dnib: 1},
	{n: 5, bits: 6, nib: 3, dnib: 0},
	{n: 4, bits: 8, nib: 1, nodnb: true},
	{n: 3, bits: 10, nib: 2, dnib: 3},
	{n: 2, bits: 15, nib: 2, dnib: 2},
	{n: 1, bits: 30, nib: 2, dnib: 1},
}

func fits(d int64, bits uint) bool {
	lim := int64(1) << (bits - 1)
	return d >= -lim && d < lim
}

// encodeSteim2 packs samples. It reports false if a difference does not fit in 30 bits.
// The first difference is 0, as libmseed writes it when there is no previous record.
func encodeSteim2(s []int32) ([]byte, bool) {
	out, n, ok := packSteim2(s, 0)
	if !ok || n != len(s) {
		return nil, false
	}
	return out, true
}

// packSteim2 packs as many leading samples as fit in maxFrames 64-byte frames (0 = no limit). It returns the
// frames, the number of samples packed, and false if a difference within them does not fit in 30 bits.
func packSteim2(s []int32, maxFrames int) ([]byte, int, bool) {
	diffs := make([]int64, len(s))
	for i := 1; i < len(s); i++ {
		diffs[i] = int64(s[i]) - int64(s[i-1])
	}
	var words []uint32 // data words in frame order, with control words and X0/Xn reserved
	var nibs []uint32
	frameWord := 0 // index of the next word within its frame
	frames := 0
	full := func() bool { return maxFrames > 0 && frameWord == 0 && frames == maxFrames }
	push := func(w, nib uint32) {
		if frameWord == 0 {
			words = append(words, 0) // control word placeholder
			nibs = append(nibs, 0)
			frameWord = 1
			frames++
		}
		words = append(words, w)
		nibs = append(nibs, nib)
		frameWord++
		if frameWord == steimWordsPerFrame {
			frameWord = 0
		}
	}
	push(uint32(s[0]), 0) // X0
	push(0, 0)            // Xn, set once the packed count is known
	i := 0
	for i < len(diffs) && !full() {
		left := len(diffs) - i
		packed := false
		for _, p := range steim2Packings {
			if p.n > left {
				continue
			}
			ok := true
			for k := 0; k < p.n; k++ {
				if !fits(diffs[i+k], p.bits) {
					ok = false
					break
				}
			}
			if !ok {
				continue
			}
			var w uint32
			mask := uint32(1)<<p.bits - 1
			for k := 0; k < p.n; k++ {
				w |= (uint32(diffs[i+k]) & mask) << (p.bits * uint(p.n-1-k))
			}
			if !p.nodnb {
				w |= p.dnib << 30
			}
			push(w, p.nib)
			i += p.n
			packed = true
			break
		}
		if !packed {
			return nil, 0, false // a difference wider than 30 bits
		}
	}
	words[2] = uint32(s[i-1]) // Xn: the last packed sample
	for frameWord != 0 {      // pad the last frame
		push(0, 0)
	}
	out := make([]byte, 4*len(words))
	for f := 0; f < len(words); f += steimWordsPerFrame {
		var ctrl uint32
		for k := 1; k < steimWordsPerFrame; k++ {
			ctrl |= nibs[f+k] << (2 * uint(15-k))
		}
		words[f] = ctrl
	}
	for k, w := range words {
		binary.BigEndian.PutUint32(out[4*k:], w)
	}
	return out, i, true
}

func signExtend(v uint32, bits uint) int32 {
	shift := 32 - bits
	return int32(v<<shift) >> shift
}

// decodeSteim decodes Steim-1 or Steim-2 frames into n samples and checks the last sample against Xn.
func decodeSteim(data []byte, n int, steim2 bool) ([]int32, error) {
	if len(data)%steimFrameBytes != 0 || len(data) == 0 {
		return nil, fmt.Errorf("%w: data length %d is not whole frames", ErrSteim, len(data))
	}
	if n == 0 {
		return nil, nil
	}
	diffs := make([]int32, 0, n)
	var x0, xn int32
	for f := 0; f < len(data); f += steimFrameBytes {
		ctrl := binary.BigEndian.Uint32(data[f:])
		for k := 1; k < steimWordsPerFrame; k++ {
			w := binary.BigEndian.Uint32(data[f+4*k:])
			nib := (ctrl >> (2 * uint(15-k))) & 3
			if f == 0 && (k == 1 || k == 2) {
				if k == 1 {
					x0 = int32(w)
				} else {
					xn = int32(w)
				}
				continue
			}
			switch {
			case nib == 0:
				continue
			case nib == 1:
				for b := 0; b < 4; b++ {
					diffs = append(diffs, int32(int8(w>>(8*uint(3-b)))))
				}
			case !steim2 && nib == 2:
				diffs = append(diffs, int32(int16(w>>16)), int32(int16(w)))
			case !steim2 && nib == 3:
				diffs = append(diffs, int32(w))
			default:
				dnib := w >> 30
				var cnt int
				var bits uint
				switch {
				case nib == 2 && dnib == 1:
					cnt, bits = 1, 30
				case nib == 2 && dnib == 2:
					cnt, bits = 2, 15
				case nib == 2 && dnib == 3:
					cnt, bits = 3, 10
				case nib == 3 && dnib == 0:
					cnt, bits = 5, 6
				case nib == 3 && dnib == 1:
					cnt, bits = 6, 5
				case nib == 3 && dnib == 2:
					cnt, bits = 7, 4
				default:
					return nil, fmt.Errorf("%w: bad sub-code %d for code %d", ErrSteim, dnib, nib)
				}
				mask := uint32(1)<<bits - 1
				for b := 0; b < cnt; b++ {
					diffs = append(diffs, signExtend((w>>(bits*uint(cnt-1-b)))&mask, bits))
				}
			}
		}
	}
	if len(diffs) < n {
		return nil, fmt.Errorf("%w: %d differences for %d samples", ErrSteim, len(diffs), n)
	}
	out := make([]int32, n)
	out[0] = x0
	for i := 1; i < n; i++ {
		out[i] = out[i-1] + diffs[i]
	}
	if out[n-1] != xn {
		return nil, fmt.Errorf("%w: last sample %d, Xn %d", ErrSteim, out[n-1], xn)
	}
	return out, nil
}
