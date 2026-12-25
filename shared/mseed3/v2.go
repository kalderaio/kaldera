package mseed3

import (
	"encoding/binary"
	"fmt"
	"math"
	"time"
)

// miniSEED 2.4 output, for tools that do not read miniSEED 3 yet (ObsPy 1.5, older SeisComP and Swarm).
// The platform stores miniSEED 3 and converts at the read edge. Steim frames are the same in both
// versions; only the header differs, and a 2.4 record has a fixed length, so one v3 record can become several.
//
// Layout of each 2.4 record written here (big-endian):
//
//	0   sequence number, 6 ASCII digits      6  quality 'D'     7  reserved ' '
//	8   station (5)   13 location (2)   15 channel (3)   18 network (2), space padded
//	20  BTIME: year u16, day u16, hour, minute, second, unused, 0.0001 s u16
//	30  sample count u16   32 rate factor i16   34 rate multiplier i16
//	36  activity flags     37 I/O flags          38 quality flags      39 blockette count
//	40  time correction i32   44 data offset u16   46 first blockette offset u16
//	48  blockette 1000: type, next, encoding, word order (1 = big-endian), log2 record length, reserved
//	56  blockette 1001 (only when the start has microseconds below 100 µs): type, next, timing quality, µs, reserved, frames
//	64  data
//
// Time precision in 2.4 is one microsecond. Nanoseconds below that are dropped.
// DecodeV2 reads 2.4 records (any blockette 1000 record length; Steim-1/2, 16/32-bit integers, text).

// V2RecordLength is the record length the platform serves: 512 bytes, which every SEED reader accepts.
const V2RecordLength = 512

const v2DataOffset = 64

// EncodeV2 converts a record into one or more miniSEED 2.4 records of reclen bytes (a power of two, 256 to 65536).
// firstSeq is the sequence number of the first record; it returns the records and the next sequence number.
func EncodeV2(r *Record, reclen, firstSeq int) ([][]byte, int, error) {
	if reclen < 256 || reclen > 65536 || reclen&(reclen-1) != 0 {
		return nil, firstSeq, fmt.Errorf("%w: record length %d", ErrInvalid, reclen)
	}
	n, err := ParseSID(r.SID)
	if err != nil {
		return nil, firstSeq, err
	}
	if len(n.Network) > 2 || len(n.Station) > 5 || len(n.Location) > 2 || len(n.Channel) != 3 {
		return nil, firstSeq, fmt.Errorf("%w: %s cannot be written as SEED 2.4 codes", ErrInvalid, r.SID)
	}
	factor, mult, err := v2Rate(r.SampleRate)
	if err != nil {
		return nil, firstSeq, err
	}
	frames := (reclen - v2DataOffset) / steimFrameBytes
	seq := firstSeq
	var out [][]byte
	emit := func(start time.Time, nsamp int, enc byte, data []byte) error {
		b, err := v2Header(n, start, nsamp, factor, mult, r.Flags, enc, reclen, seq)
		if err != nil {
			return err
		}
		copy(b[v2DataOffset:], data)
		out = append(out, b)
		seq++
		if seq > 999999 {
			seq = 1
		}
		return nil
	}

	if r.Encoding == EncodingText && r.Text != nil {
		chunk := reclen - v2DataOffset
		for off := 0; off < len(r.Text); off += chunk {
			end := min(off+chunk, len(r.Text))
			if err := emit(r.Start, end-off, EncodingText, r.Text[off:end]); err != nil {
				return nil, firstSeq, err
			}
		}
		return out, seq, nil
	}

	for off := 0; off < len(r.Samples); {
		start := r.Start.Add(SampleOffset(off, r.SampleRate))
		data, used, ok := packSteim2(r.Samples[off:], frames)
		enc := byte(EncodingSteim2)
		if !ok {
			// A difference wider than 30 bits: this record falls back to 32-bit integers, big-endian.
			used = min(len(r.Samples)-off, (reclen-v2DataOffset)/4)
			data = make([]byte, 4*used)
			for k := 0; k < used; k++ {
				binary.BigEndian.PutUint32(data[4*k:], uint32(r.Samples[off+k]))
			}
			enc = EncodingInt32
		}
		if err := emit(start, used, enc, data); err != nil {
			return nil, firstSeq, err
		}
		off += used
	}
	return out, seq, nil
}

func v2Header(n NSLC, start time.Time, nsamp int, factor, mult int16, v3flags, enc byte, reclen, seq int) ([]byte, error) {
	if nsamp > math.MaxUint16 {
		return nil, fmt.Errorf("%w: %d samples in one 2.4 record", ErrInvalid, nsamp)
	}
	t := start.UTC()
	rounded := t.Round(100 * time.Microsecond)
	usec := int(t.Sub(rounded) / time.Microsecond) // -50 to +49
	b := make([]byte, reclen)
	copy(b[0:6], fmt.Sprintf("%06d", seq))
	b[6], b[7] = 'D', ' '
	pad := func(dst []byte, s string) {
		for i := range dst {
			dst[i] = ' '
		}
		copy(dst, s)
	}
	pad(b[8:13], n.Station)
	pad(b[13:15], n.Location)
	pad(b[15:18], n.Channel)
	pad(b[18:20], n.Network)
	binary.BigEndian.PutUint16(b[20:], uint16(rounded.Year()))
	binary.BigEndian.PutUint16(b[22:], uint16(rounded.YearDay()))
	b[24], b[25], b[26] = byte(rounded.Hour()), byte(rounded.Minute()), byte(rounded.Second())
	binary.BigEndian.PutUint16(b[28:], uint16(rounded.Nanosecond()/100000))
	binary.BigEndian.PutUint16(b[30:], uint16(nsamp))
	binary.BigEndian.PutUint16(b[32:], uint16(factor))
	binary.BigEndian.PutUint16(b[34:], uint16(mult))
	if v3flags&FlagCalibration != 0 {
		b[36] |= 0x01
	}
	if v3flags&FlagClockLocked != 0 {
		b[37] |= 0x20
	}
	if v3flags&FlagTimeQuestionable != 0 {
		b[38] |= 0x80
	}
	blockettes := 1
	if usec != 0 {
		blockettes = 2
	}
	b[39] = byte(blockettes)
	binary.BigEndian.PutUint16(b[44:], v2DataOffset)
	binary.BigEndian.PutUint16(b[46:], 48)
	// Blockette 1000.
	binary.BigEndian.PutUint16(b[48:], 1000)
	if blockettes == 2 {
		binary.BigEndian.PutUint16(b[50:], 56)
	}
	b[52] = enc
	b[53] = 1 // big-endian
	b[54] = byte(math.Log2(float64(reclen)))
	if blockettes == 2 {
		binary.BigEndian.PutUint16(b[56:], 1001)
		b[61] = byte(int8(usec))
	}
	return b, nil
}

// v2Rate expresses a sample rate as the SEED 2.4 factor and multiplier. It never approximates: a rate that cannot be
// written within one part in a million is refused.
func v2Rate(rate float64) (int16, int16, error) {
	near := func(a, b float64) bool { return math.Abs(a-b) <= 1e-6*math.Abs(b) }
	if rate == 0 {
		return 0, 0, nil // text and other non-sampled records
	}
	if rate >= 1 {
		if r := math.Round(rate); near(rate, r) && r <= math.MaxInt16 {
			return int16(r), 1, nil
		}
	}
	if rate > 0 && rate < 1 {
		if p := math.Round(1 / rate); near(1/rate, p) && p <= math.MaxInt16 {
			return int16(-p), 1, nil // a negative factor is a period in seconds
		}
	}
	if rate > 0 {
		if f := math.Round(rate * 100); near(rate*100, f) && f >= 1 && f <= math.MaxInt16 {
			return int16(f), -100, nil // a negative multiplier divides
		}
	}
	return 0, 0, fmt.Errorf("%w: sample rate %v cannot be written exactly in SEED 2.4", ErrInvalid, rate)
}
