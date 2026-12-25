package segments

import (
	"bytes"
	"context"
	"image"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// jpegWithExif is a real JPEG with an APP1 EXIF segment carrying a fake GPS tag, and a comment.
func jpegWithExif(t *testing.T) []byte {
	t.Helper()
	var img bytes.Buffer
	if err := jpeg.Encode(&img, image.NewGray(image.Rect(0, 0, 8, 8)), nil); err != nil {
		t.Fatal(err)
	}
	b := img.Bytes()
	app1 := append([]byte{0xFF, 0xE1, 0x00, 0x10}, []byte("Exif\x00\x00GPS-7.54")...)
	com := append([]byte{0xFF, 0xFE, 0x00, 0x07}, []byte("hello")...)
	out := append([]byte{}, b[:2]...)
	out = append(out, app1...)
	out = append(out, com...)
	return append(out, b[2:]...)
}

func TestStripJPEGMetadata(t *testing.T) {
	in := jpegWithExif(t)
	out, err := StripJPEGMetadata(in)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(out, []byte("GPS")) || bytes.Contains(out, []byte("hello")) {
		t.Fatal("metadata survived")
	}
	if _, err := jpeg.Decode(bytes.NewReader(out)); err != nil {
		t.Fatalf("stripped image does not decode: %v", err)
	}
	span := append([]byte{0xFF, 0xD8, 0xFF, 0xFE, 0, 43}, "kal-thermal palette=ironbow min=0 max=450"...)
	span = append(span, in[2:]...)
	if out, err := StripJPEGMetadata(span); err != nil || !bytes.Contains(out, []byte("kal-thermal palette=ironbow min=0 max=450")) || bytes.Contains(out, []byte("GPS")) {
		t.Fatalf("the thermal span did not survive alone: %v", err)
	}
	if _, err := StripJPEGMetadata([]byte("not a jpeg")); err == nil {
		t.Fatal("accepted a non-JPEG")
	}
}

func TestNameTime(t *testing.T) {
	want := time.Date(2026, 11, 29, 10, 15, 0, 0, time.UTC)
	for _, name := range []string{"20261129T101500Z.jpg", "CAM1_20261129_101500.mp4", "rec-20261129-101500.mp4", "1795947300.jpg"} {
		got, ok := NameTime(name)
		if !ok || !got.Equal(want) {
			t.Errorf("%s: got %v %v", name, got, ok)
		}
	}
	if _, ok := NameTime("clip.mp4"); ok {
		t.Error("found a time in a name without one")
	}
}

type camUpload struct {
	start, end time.Time
	ct         string
}

func TestSpoolIsUploadedAndRemoved(t *testing.T) {
	dir := t.TempDir()
	c := &Collector{SID: "FDSN:XX_ST01_CM_Y_I_V", Dir: dir, StateFile: filepath.Join(t.TempDir(), "s.json"), Snapshot: &Snapshot{Every: 10 * time.Second}}
	c.UseSnapshotDefaults()
	frame := filepath.Join(dir, "20261129T101500Z.jpg")
	if err := os.WriteFile(frame, []byte("frame"), 0o600); err != nil {
		t.Fatal(err)
	}
	old := time.Now().Add(-time.Hour)
	_ = os.Chtimes(frame, old, old)
	var got []camUpload
	up := func(_ context.Context, _ string, start, end time.Time, _ string, ct string, _ io.Reader, _ int64) error {
		got = append(got, camUpload{start, end, ct})
		return nil
	}
	if n, err := c.Scan(context.Background(), up, time.Now()); n != 1 || err != nil {
		t.Fatalf("scan: %d %v", n, err)
	}
	if want := time.Date(2026, 11, 29, 10, 15, 0, 0, time.UTC); !got[0].start.Equal(want) || got[0].end.Sub(got[0].start) != 10*time.Second || got[0].ct != "image/jpeg" {
		t.Fatalf("upload: %+v", got[0])
	}
	if _, err := os.Stat(frame); !os.IsNotExist(err) {
		t.Fatal("frame was not removed after it was stored")
	}
}

func TestMtimeTimingAndForgetting(t *testing.T) {
	dir := t.TempDir()
	c := &Collector{SID: "FDSN:XX_ST01_CM_Y_V_V", Dir: dir, Patterns: []string{"*.mp4"}, Timing: "mtime", Period: 5 * time.Minute, StateFile: filepath.Join(t.TempDir(), "s.json")}
	clip := filepath.Join(dir, "clip.mp4")
	_ = os.WriteFile(clip, []byte("clip"), 0o600)
	end := time.Now().Add(-time.Hour).Truncate(time.Second)
	_ = os.Chtimes(clip, end, end)
	var got []camUpload
	up := func(_ context.Context, _ string, start, e time.Time, _ string, _ string, _ io.Reader, _ int64) error {
		got = append(got, camUpload{start: start, end: e})
		return nil
	}
	if n, _ := c.Scan(context.Background(), up, time.Now()); n != 1 || !got[0].end.Equal(end.UTC()) || got[0].end.Sub(got[0].start) != 5*time.Minute {
		t.Fatalf("clip span: %+v", got)
	}
	if n, _ := c.Scan(context.Background(), up, time.Now()); n != 0 {
		t.Fatal("an unchanged clip was sent again")
	}
	_ = os.Remove(clip)
	_, _ = c.Scan(context.Background(), up, time.Now())
	b, _ := os.ReadFile(c.StateFile)
	if bytes.Contains(b, []byte("clip.mp4")) {
		t.Fatal("state still remembers a file that is gone")
	}
}

func TestSnapshotTakesACleanFrame(t *testing.T) {
	img := jpegWithExif(t)
	cam := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, p, ok := r.BasicAuth(); !ok || u != "viewer" || p != "secret" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		_, _ = w.Write(img)
	}))
	defer cam.Close()
	dir := t.TempDir()
	s := &Snapshot{URL: cam.URL, Username: "viewer", Password: "secret"}
	at := time.Date(2026, 11, 29, 10, 15, 0, 0, time.UTC)
	if err := s.take(context.Background(), cam.Client(), dir, at); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(filepath.Join(dir, "20261129T101500Z.jpg"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(b, []byte("GPS")) {
		t.Fatal("the stored frame kept the camera's GPS tag")
	}
	bad := &Snapshot{URL: cam.URL}
	if err := bad.take(context.Background(), cam.Client(), dir, at.Add(time.Minute)); err == nil {
		t.Fatal("a refused request stored a frame")
	}
}

func TestSpoolTrimDropsOldestFirst(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []string{"20261129T100000Z.jpg", "20261129T100100Z.jpg", "20261129T100200Z.jpg"} {
		_ = os.WriteFile(filepath.Join(dir, n), make([]byte, 100), 0o600)
	}
	(&Snapshot{MaxSpool: 250}).trim(dir)
	left, _ := filepath.Glob(filepath.Join(dir, "*.jpg"))
	if len(left) != 2 || filepath.Base(left[0]) != "20261129T100100Z.jpg" {
		t.Fatalf("left: %v", left)
	}
}

func TestRedact(t *testing.T) {
	if got := redact("http://admin:pw@10.0.0.5/snap.jpg"); got != "http://***@10.0.0.5/snap.jpg" {
		t.Fatal(got)
	}
}
