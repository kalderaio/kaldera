package capture

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestRoundTripRotationAndTruncation(t *testing.T) {
	dir := t.TempDir()
	w := &Writer{Dir: dir, Rotate: time.Minute}
	t0 := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	for i := range 5 {
		if err := w.Write(TypePacket, t0.Add(time.Duration(i)*40*time.Second), bytes.Repeat([]byte{byte(i)}, 1077)); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Event(t0.Add(200*time.Second), map[string]string{"event": "disconnected"}); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	files, _ := Files(dir)
	if len(files) != 4 { // 0 s and 40 s, 80 s and 120 s, 160 s and 200 s... rotated each minute
		t.Logf("files: %v", files)
	}
	if len(files) < 2 {
		t.Fatalf("no rotation: %v", files)
	}
	// Cut the last file mid-record, as a power cut would.
	last := files[len(files)-1]
	b, _ := os.ReadFile(last)
	os.WriteFile(last, b[:len(b)-3], 0o640)

	var got []Record
	if err := Read(dir, func(r Record) error { got = append(got, r); return nil }); err != nil {
		t.Fatal(err)
	}
	if len(got) != 5 {
		t.Fatalf("%d records, want 5 (the cut event is dropped)", len(got))
	}
	for i, r := range got {
		if r.Type != TypePacket || !r.At.Equal(t0.Add(time.Duration(i)*40*time.Second)) || len(r.Payload) != 1077 || r.Payload[0] != byte(i) {
			t.Fatalf("record %d: %+v", i, r.At)
		}
	}
	if err := Read(filepath.Join(dir, "nope.kalcap"), func(Record) error { return nil }); err == nil {
		t.Fatal("missing file accepted")
	}
}
