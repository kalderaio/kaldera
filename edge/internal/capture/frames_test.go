package capture

import (
	"bytes"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/edge/internal/scream"
	"github.com/openkaldera/kaldera/shared/gcf"
)

func v31(block []byte, length int, seq uint16) []byte {
	p := make([]byte, length)
	copy(p, block)
	p[scream.BlockLen] = scream.V31
	p[scream.BlockLen+1] = 9
	copy(p[scream.BlockLen+2:], "screamsim")
	p[length-3], p[length-2] = byte(seq>>8), byte(seq) // where a real capture will tell us it is
	p[length-1] = 1
	return p
}

// Packets split across arbitrary chunks are reassembled, v31 at either candidate length is framed by finding the
// next packet start, and a new connection resets the framer.
func TestFramesFromRawChunks(t *testing.T) {
	t0 := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	var stream []byte
	for i := range 6 {
		b, err := gcf.EncodeData("DL2401", "ST01Z2", t0.Add(time.Duration(i)*time.Second), 100, make([]int32, 100))
		if err != nil {
			t.Fatal(err)
		}
		switch {
		case i < 2:
			p, _ := scream.EncodeV40(b, uint16(65535+i), "screamsim")
			stream = append(stream, p...)
		default:
			stream = append(stream, v31(b, scream.V31Len-2, uint16(100+i))...)
		}
	}
	// A trailing v40 packet so the last v31 has a successor to confirm its length.
	b, _ := gcf.EncodeData("DL2401", "ST01Z2", t0.Add(6*time.Second), 100, make([]int32, 100))
	p, _ := scream.EncodeV40(b, 7, "screamsim")
	stream = append(stream, p...)

	dir := t.TempDir()
	w := &Writer{Dir: dir}
	w.Event(t0, map[string]string{"event": "connected"})
	for i := 0; i < len(stream); i += 333 {
		w.Write(TypeRaw, t0.Add(time.Duration(i)), stream[i:min(i+333, len(stream))])
	}
	w.Event(t0, map[string]string{"event": "disconnected"})
	w.Event(t0, map[string]string{"event": "connected"})
	w.Write(TypeRaw, t0, stream[:500]) // half a packet, then the capture ends
	w.Close()

	var got []Frame
	connects := 0
	f, err := Frames(dir, func(fr Frame) { got = append(got, fr) }, func(r Record) {
		if bytes.Contains(r.Payload, []byte(`"connected"`)) {
			connects++
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 7 || f.Versions[scream.V40] != 3 || f.Versions[scream.V31] != 4 || connects != 2 {
		t.Fatalf("frames %d, versions %v, connects %d", len(got), f.Versions, connects)
	}
	if f.V31Lengths[scream.V31Len-2] != 4 || f.Resyncs != 0 {
		t.Fatalf("v31 lengths %v, resyncs %d", f.V31Lengths, f.Resyncs)
	}
	for i, fr := range got {
		blk, err := gcf.Decode(fr.Raw[:scream.BlockLen])
		if err != nil || !blk.Start.Equal(t0.Add(time.Duration(i)*time.Second)) {
			t.Fatalf("frame %d: %v %v", i, err, blk)
		}
	}
}
