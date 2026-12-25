// Package gcf decodes and encodes Güralp Compressed Format (GCF) blocks.
//
// A GCF block is at most 1024 bytes: a 16-byte big-endian header, then for data blocks a forward
// integrating constant (FIC), first differences of 8, 16 or 32 bits, and a reverse integrating
// constant (RIC). The first difference is always zero, so the first sample equals the FIC, and the
// RIC must equal the last decoded sample. A block that breaks either rule is refused.
//
// Header layout (bytes):
//
//	0-3   system ID, base 36. If bit 31 is set the ID is extended: bit 30 marks the double-extended
//	      form (21-bit ID), otherwise 26 bits. Bits 27-29 hold the gain code, bit 26 the instrument type.
//	4-7   stream ID, base 36 (for example "6018Z2": unit, component, tap)
//	8-11  time: top 15 bits are days since 1989-11-17, low 17 bits are seconds of the day
//	12    TTL (unused here)
//	13    sample rate in Hz, or a code for rates below 1 Hz and above 250 Hz
//	14    low 3 bits: compression (1, 2 or 4 = 32-, 16- or 8-bit differences);
//	      top 4 bits: fractional start time numerator, for rates above 250 Hz
//	15    number of 4-byte records (at most 250)
//
// Sources: Güralp's scream2ew gcf.c (GPL, read for the format only), Pyrocko's gcf reader, and
// ObsPy's GCF support, which is used to generate the conformance vectors in testdata.
package gcf

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"
)

// BlockLen is the size of every GCF block on the wire and on disk.
const BlockLen = 1024

const (
	headerLen  = 16
	maxRecords = 250
	// Data area between the header and the end of the block: FIC + differences + RIC.
	maxDataBytes = BlockLen - headerLen - 8
)

// Epoch is time zero for GCF day numbers.
var Epoch = time.Date(1989, 11, 17, 0, 0, 0, 0, time.UTC)

// Kind says what a block carries.
type Kind int

const (
	KindData Kind = iota
	KindStatus
	KindUnifiedStatus
	KindStrongMotion
	KindCDStatus
	KindBytePipe
	KindInformation
)

func (k Kind) String() string {
	switch k {
	case KindData:
		return "data"
	case KindStatus:
		return "status"
	case KindUnifiedStatus:
		return "unified-status"
	case KindStrongMotion:
		return "strong-motion"
	case KindCDStatus:
		return "cd-status"
	case KindBytePipe:
		return "byte-pipe"
	case KindInformation:
		return "information"
	}
	return fmt.Sprintf("kind(%d)", int(k))
}

// Errors returned by Decode. Callers count them by kind; none of them is ever ignored.
var (
	ErrShort          = errors.New("gcf: block shorter than header")
	ErrRecords        = errors.New("gcf: record count out of range")
	ErrCompression    = errors.New("gcf: unknown compression code")
	ErrFirstDiff      = errors.New("gcf: first difference is not zero")
	ErrRIC            = errors.New("gcf: last sample does not match RIC")
	ErrSampleRate     = errors.New("gcf: unsupported sample rate code")
	ErrBlockType      = errors.New("gcf: unknown non-data block type")
	ErrTime           = errors.New("gcf: seconds of day out of range")
	ErrUnsupportedEnc = errors.New("gcf: cannot encode")
)

// Block is one decoded GCF block.
type Block struct {
	SystemID string
	StreamID string
	Kind     Kind
	// Start is the time of the first sample, including any fractional offset.
	Start time.Time
	// SampleRate in Hz. Zero for non-data blocks.
	SampleRate float64
	// Compression is 1, 2 or 4 for data blocks (bytes per difference: 4, 2, 1).
	Compression int
	Records     int
	// Gain and InstrumentType come from an extended system ID. Gain is 0 when absent.
	Gain           int
	InstrumentType int
	Extended       bool
	TTL            int
	// Samples holds decoded counts for data blocks.
	Samples []int32
	// Text holds the payload of status and information blocks.
	Text []byte
}

// Component is the component letter of a data stream ID (Z, N, E, X, C or M).
func (b *Block) Component() byte {
	if len(b.StreamID) < 2 {
		return 0
	}
	return b.StreamID[len(b.StreamID)-2]
}

// End is the time of the last sample.
func (b *Block) End() time.Time {
	if b.SampleRate <= 0 || len(b.Samples) == 0 {
		return b.Start
	}
	return b.Start.Add(time.Duration(float64(len(b.Samples)-1) / b.SampleRate * float64(time.Second)))
}

type rateCode struct {
	rate  float64
	denom int // fractional time denominator; 0 means whole seconds
}

// Codes for rates outside 1-250 Hz (Güralp GCF reference, table 3.1).
var specialRates = map[byte]rateCode{
	157: {0.1, 0},
	161: {0.125, 0},
	162: {0.2, 0},
	164: {0.25, 0},
	167: {0.5, 0},
	171: {400, 8},
	174: {500, 2},
	176: {1000, 4},
	179: {2000, 8},
	181: {4000, 16},
}

// Decode parses one GCF block. buf may be longer than the block's content; at most BlockLen bytes are read.
func Decode(buf []byte) (*Block, error) {
	if len(buf) < headerLen {
		return nil, ErrShort
	}
	if len(buf) > BlockLen {
		buf = buf[:BlockLen]
	}
	b := &Block{}

	sys := binary.BigEndian.Uint32(buf[0:4])
	if sys&0x80000000 != 0 {
		b.Extended = true
		b.InstrumentType = int((sys >> 26) & 1)
		b.Gain = [8]int{0, 1, 2, 4, 8, 16, 32, 64}[(sys>>27)&7]
		if sys&(1<<30) != 0 {
			sys &= 1<<21 - 1
		} else {
			sys &= 1<<26 - 1
		}
	}
	b.SystemID = Base36(sys)
	b.StreamID = Base36(binary.BigEndian.Uint32(buf[4:8]))

	ts := binary.BigEndian.Uint32(buf[8:12])
	day, sec := ts>>17, ts&0x1ffff
	if sec >= 86400 {
		return nil, ErrTime
	}
	b.Start = Epoch.Add(time.Duration(day)*24*time.Hour + time.Duration(sec)*time.Second)
	b.TTL = int(buf[12])
	rate := buf[13]
	comp := buf[14]
	b.Records = int(buf[15])
	if b.Records > maxRecords {
		return nil, ErrRecords
	}

	if rate == 0 {
		return decodeNonData(b, buf, comp)
	}

	b.Kind = KindData
	if rc, ok := specialRates[rate]; ok {
		b.SampleRate = rc.rate
		if rc.denom > 0 {
			num := int(comp >> 4)
			if num >= rc.denom {
				return nil, fmt.Errorf("%w: fractional numerator %d >= %d", ErrSampleRate, num, rc.denom)
			}
			b.Start = b.Start.Add(time.Duration(num) * time.Second / time.Duration(rc.denom))
		}
	} else if rate > 250 {
		return nil, fmt.Errorf("%w: %d", ErrSampleRate, rate)
	} else {
		b.SampleRate = float64(rate)
	}
	b.Compression = int(comp & 7)
	if b.Compression != 1 && b.Compression != 2 && b.Compression != 4 {
		return nil, fmt.Errorf("%w: %d", ErrCompression, b.Compression)
	}
	n := b.Compression * b.Records
	need := headerLen + 4 + b.Records*4 + 4
	if len(buf) < need {
		return nil, fmt.Errorf("%w: need %d bytes, have %d", ErrShort, need, len(buf))
	}
	if n == 0 {
		return nil, fmt.Errorf("%w: data block with no samples", ErrRecords)
	}

	p := buf[headerLen:]
	val := int32(binary.BigEndian.Uint32(p[0:4]))
	d := p[4 : 4+b.Records*4]
	ric := int32(binary.BigEndian.Uint32(p[4+b.Records*4:]))

	samples := make([]int32, n)
	for i := 0; i < n; i++ {
		var diff int32
		switch b.Compression {
		case 4:
			diff = int32(int8(d[i]))
		case 2:
			diff = int32(int16(binary.BigEndian.Uint16(d[2*i:])))
		case 1:
			diff = int32(binary.BigEndian.Uint32(d[4*i:]))
		}
		if i == 0 && diff != 0 {
			return nil, ErrFirstDiff
		}
		val += diff // wraps modulo 2^32, as the format specifies
		samples[i] = val
	}
	if samples[n-1] != ric {
		return nil, fmt.Errorf("%w: last %d, RIC %d", ErrRIC, samples[n-1], ric)
	}
	b.Samples = samples
	return b, nil
}

func decodeNonData(b *Block, buf []byte, comp byte) (*Block, error) {
	suffix := ""
	if len(b.StreamID) >= 2 {
		suffix = b.StreamID[len(b.StreamID)-2:]
	}
	switch {
	case comp == 4 && suffix == "00":
		b.Kind = KindStatus
	case comp == 4 && suffix == "01":
		b.Kind = KindUnifiedStatus
	case comp == 4 && suffix == "SM":
		b.Kind = KindStrongMotion
	case suffix == "CD":
		b.Kind = KindCDStatus
	case comp == 4 && suffix == "BP":
		b.Kind = KindBytePipe
	case suffix == "IB":
		b.Kind = KindInformation
	default:
		return nil, fmt.Errorf("%w: stream %s", ErrBlockType, b.StreamID)
	}
	n := b.Records * 4
	if headerLen+n > len(buf) {
		n = len(buf) - headerLen
	}
	b.Text = append([]byte(nil), buf[headerLen:headerLen+n]...)
	return b, nil
}

const base36Digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"

// Base36 renders a GCF identifier.
func Base36(v uint32) string {
	if v == 0 {
		return "0"
	}
	var out [8]byte
	i := len(out)
	for v > 0 {
		i--
		out[i] = base36Digits[v%36]
		v /= 36
	}
	return string(out[i:])
}

// ParseBase36 is the inverse of Base36.
func ParseBase36(s string) (uint32, error) {
	s = strings.ToUpper(s)
	if s == "" || len(s) > 6 {
		return 0, fmt.Errorf("gcf: identifier %q must be 1 to 6 characters", s)
	}
	var v uint64
	for i := 0; i < len(s); i++ {
		d := strings.IndexByte(base36Digits, s[i])
		if d < 0 {
			return 0, fmt.Errorf("gcf: identifier %q has invalid character %q", s, s[i])
		}
		v = v*36 + uint64(d)
	}
	if v > math.MaxUint32 {
		return 0, fmt.Errorf("gcf: identifier %q overflows", s)
	}
	return uint32(v), nil
}

// EncodeData builds a data block. It is used by the Scream simulator and by tests; the gateway only decodes.
// start must be on a whole second (rates of 1-250 Hz only). It picks the smallest difference size that fits.
// At most 1000 samples fit in a block (8-bit differences), fewer when differences are larger.
func EncodeData(systemID, streamID string, start time.Time, rate int, samples []int32) ([]byte, error) {
	if rate < 1 || rate > 250 {
		return nil, fmt.Errorf("%w: rate %d", ErrUnsupportedEnc, rate)
	}
	if _, special := specialRates[byte(rate)]; special {
		return nil, fmt.Errorf("%w: rate %d collides with a special code", ErrUnsupportedEnc, rate)
	}
	if len(samples) == 0 {
		return nil, fmt.Errorf("%w: no samples", ErrUnsupportedEnc)
	}
	start = start.UTC()
	if start.Before(Epoch) || start.Nanosecond() != 0 {
		return nil, fmt.Errorf("%w: start %s must be whole seconds after the GCF epoch", ErrUnsupportedEnc, start)
	}
	comp := 4
	for i := 1; i < len(samples); i++ {
		d := int64(samples[i]) - int64(samples[i-1])
		switch {
		case d < math.MinInt16 || d > math.MaxInt16:
			comp = 1
		case (d < math.MinInt8 || d > math.MaxInt8) && comp == 4:
			comp = 2
		}
	}
	// A record holds comp samples, so the count must divide evenly. Fall back to wider differences.
	for comp > 1 && len(samples)%comp != 0 {
		comp /= 2
	}
	if len(samples)/comp > maxRecords || len(samples)*(4/comp) > maxDataBytes {
		return nil, fmt.Errorf("%w: %d samples do not fit compression %d", ErrUnsupportedEnc, len(samples), comp)
	}
	sys, err := ParseBase36(systemID)
	if err != nil {
		return nil, err
	}
	str, err := ParseBase36(streamID)
	if err != nil {
		return nil, err
	}
	buf := make([]byte, BlockLen)
	binary.BigEndian.PutUint32(buf[0:], sys)
	binary.BigEndian.PutUint32(buf[4:], str)
	el := start.Sub(Epoch)
	day := uint32(el / (24 * time.Hour))
	sec := uint32((el % (24 * time.Hour)) / time.Second)
	binary.BigEndian.PutUint32(buf[8:], day<<17|sec)
	buf[13] = byte(rate)
	buf[14] = byte(comp)
	records := len(samples) / comp
	buf[15] = byte(records)
	p := buf[headerLen:]
	binary.BigEndian.PutUint32(p[0:], uint32(samples[0]))
	d := p[4:]
	for i := range samples {
		var diff int32
		if i > 0 {
			diff = samples[i] - samples[i-1]
		}
		switch comp {
		case 4:
			d[i] = byte(int8(diff))
		case 2:
			binary.BigEndian.PutUint16(d[2*i:], uint16(int16(diff)))
		case 1:
			binary.BigEndian.PutUint32(d[4*i:], uint32(diff))
		}
	}
	binary.BigEndian.PutUint32(p[4+records*4:], uint32(samples[len(samples)-1]))
	return buf, nil
}

// EncodeStatus builds a status block (stream ID ending in "00") carrying text, padded to whole records.
func EncodeStatus(systemID, streamID string, at time.Time, text string) ([]byte, error) {
	sys, err := ParseBase36(systemID)
	if err != nil {
		return nil, err
	}
	str, err := ParseBase36(streamID)
	if err != nil {
		return nil, err
	}
	if len(text) > maxRecords*4 || len(text) > BlockLen-headerLen {
		return nil, fmt.Errorf("%w: status text too long", ErrUnsupportedEnc)
	}
	buf := make([]byte, BlockLen)
	binary.BigEndian.PutUint32(buf[0:], sys)
	binary.BigEndian.PutUint32(buf[4:], str)
	el := at.UTC().Truncate(time.Second).Sub(Epoch)
	binary.BigEndian.PutUint32(buf[8:], uint32(el/(24*time.Hour))<<17|uint32((el%(24*time.Hour))/time.Second))
	buf[14] = 4
	buf[15] = byte((len(text) + 3) / 4)
	copy(buf[headerLen:], text)
	return buf, nil
}
