package capture

import (
	"encoding/json"
	"time"

	"github.com/openkaldera/kaldera/edge/internal/scream"
)

// Frame is one packet found in a capture.
type Frame struct {
	At      time.Time // arrival of the chunk that completed the frame
	Version int
	Raw     []byte
}

// Framer reassembles packets from raw chunks of one connection. A v31 packet's length is not confirmed, so the
// framer accepts either candidate and keeps the one after which the next packet starts cleanly.
type Framer struct {
	buf        []byte
	at         time.Time
	V31Lengths map[int]int // v31 length -> packets framed with it
	Resyncs    int         // bytes skipped to find a packet start again
	Versions   map[int]int // protocol version -> packets
}

var v31Lengths = []int{scream.V31Len, scream.V31Len - 2}

func (f *Framer) push(at time.Time, b []byte, emit func(Frame)) {
	f.buf = append(f.buf, b...)
	f.at = at
	for {
		if len(f.buf) <= scream.BlockLen {
			return
		}
		switch v := int(f.buf[scream.BlockLen]); v {
		case scream.V40:
			if len(f.buf) < scream.V40Len {
				return
			}
			f.take(scream.V40Len, v, emit)
		case scream.V31:
			n, ok := f.v31Length()
			if !ok {
				return // wait for more bytes
			}
			f.V31Lengths[n]++
			f.take(n, v, emit)
		default:
			f.buf = f.buf[1:] // not at a packet start: skip a byte and look again
			f.Resyncs++
		}
	}
}

// v31Length picks the candidate length after which another packet starts (its version byte is 31 or 40). With
// only one packet buffered it waits.
func (f *Framer) v31Length() (int, bool) {
	for _, n := range v31Lengths {
		if len(f.buf) < n+scream.BlockLen+1 {
			return 0, false
		}
		if v := f.buf[n+scream.BlockLen]; v == scream.V31 || v == scream.V40 {
			return n, true
		}
	}
	return v31Lengths[0], true // neither: frame at the documented length; resyncs will show the damage
}

func (f *Framer) take(n, version int, emit func(Frame)) {
	raw := append([]byte(nil), f.buf[:n]...)
	f.buf = f.buf[n:]
	f.Versions[version]++
	emit(Frame{At: f.at, Version: version, Raw: raw})
}

// Frames calls fn for every packet in the capture at path, in order, and events for every event record. It
// returns the framing statistics.
func Frames(path string, fn func(Frame), events func(Record)) (*Framer, error) {
	f := &Framer{V31Lengths: map[int]int{}, Versions: map[int]int{}}
	err := Read(path, func(r Record) error {
		switch r.Type {
		case TypeRaw:
			f.push(r.At, r.Payload, fn)
		case TypePacket:
			if len(r.Payload) <= scream.BlockLen {
				return nil
			}
			f.Versions[int(r.Payload[scream.BlockLen])]++
			fn(Frame{At: r.At, Version: int(r.Payload[scream.BlockLen]), Raw: r.Payload})
		case TypeEvent:
			var e struct {
				Event string `json:"event"`
			}
			_ = json.Unmarshal(r.Payload, &e)
			if e.Event == "connected" {
				f.buf = f.buf[:0] // a new connection starts at a packet boundary
			}
			if events != nil {
				events(r)
			}
		}
		return nil
	})
	return f, err
}
