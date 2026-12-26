package events

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"io"
	"net/http"
	"net/url"
	"testing"
	"time"
)

func testJPEG(shade uint8) []byte {
	m := image.NewGray(image.Rect(0, 0, 8, 8))
	for i := range m.Pix {
		m.SetGray(i%8, i/8, color.Gray{Y: shade})
	}
	var b bytes.Buffer
	_ = jpeg.Encode(&b, m, nil)
	return b.Bytes()
}

// withTaken adds an EXIF segment holding only DateTimeOriginal.
func withTaken(jpg []byte, taken string) []byte {
	tiff := []byte("II*\x00\x08\x00\x00\x00" +
		"\x01\x00\x69\x87\x04\x00\x01\x00\x00\x00\x1a\x00\x00\x00\x00\x00\x00\x00" +
		"\x01\x00\x03\x90\x02\x00\x14\x00\x00\x00\x2c\x00\x00\x00\x00\x00\x00\x00" + taken + "\x00")
	seg := append([]byte("Exif\x00\x00"), tiff...)
	out := append([]byte{0xFF, 0xD8, 0xFF, 0xE1, 0, byte(len(seg) + 2)}, seg...)
	return append(out, jpg[2:]...)
}

func (e *env) upload(event, token, ct string, q url.Values, body []byte) (int, EventFile, string) {
	e.t.Helper()
	req, _ := http.NewRequest("POST", e.srv.URL+"/v1/events/"+event+"/files?"+q.Encode(), bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", ct)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	var f EventFile
	_ = json.Unmarshal(b, &f)
	return resp.StatusCode, f, string(b)
}

func (e *env) files(event, token string) (out struct {
	Files  []EventFile `json:"files"`
	CanAdd bool        `json:"can_add"`
}) {
	e.t.Helper()
	code, _, b := e.do("GET", "/v1/events/"+event+"/files", token, nil)
	if code != 200 {
		e.t.Fatalf("%d %s", code, b)
	}
	if err := json.Unmarshal(b, &out); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func (e *env) contents() (n int) {
	e.t.Helper()
	if err := e.store.db.QueryRow(context.Background(), `SELECT count(*) FROM event_file_contents`).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func named(name string) url.Values { return url.Values{"filename": {name}} }

func TestEventFiles(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-07-01T00:00:00Z", "VTB"))
	ev := e.event(b)
	photo := withTaken(testJPEG(10), "2026:07:01 07:00:05")

	if code, _, body := e.upload(ev.ID, viewer, "image/jpeg", named("a.jpg"), photo); code != 403 {
		t.Fatalf("viewer: %d %s", code, body)
	}
	code, f, body := e.upload(ev.ID, analyst, "image/jpeg", named("Crater rim é.jpg"), photo)
	if code != 201 || f.Kind != "photo" || !f.MetadataStripped || !f.Removable || f.Uploader == "" {
		t.Fatalf("%d %s", code, body)
	}
	loc, _ := time.LoadLocation(e.cfg.Volcanoes[0].TimeZone)
	if want := time.Date(2026, 7, 1, 7, 0, 5, 0, loc); f.CapturedAt == nil || !f.CapturedAt.Equal(want) {
		t.Fatalf("captured %v, want %v", f.CapturedAt, want)
	}
	if code, again, _ := e.upload(ev.ID, seismo, "image/jpeg", named("b.jpg"), photo); code != 200 || again.ID != f.ID {
		t.Fatalf("same file: %d %+v", code, again)
	}
	code, h, got := e.do("GET", "/v1/events/"+ev.ID+"/files/"+f.ID+"/content", viewer, nil)
	if code != 200 || bytes.Contains(got, []byte("Exif")) || h.Get("Content-Type") != "image/jpeg" ||
		h.Get("X-Content-Type-Options") != "nosniff" || int64(len(got)) != f.Size {
		t.Fatalf("%d %v", code, h)
	}
	if l := e.files(ev.ID, viewer); len(l.Files) != 1 || l.CanAdd || l.Files[0].Removable {
		t.Fatalf("%+v", l)
	}

	camera := url.Values{"filename": {"c.jpg"}, "camera": {"FDSN:XX_CAM01_00_V_I_S"}, "captured_at": {"2026-07-01T00:00:00Z"}}
	code, cam, body := e.upload(ev.ID, seismo, "image/jpeg", camera, testJPEG(20))
	if code != 201 || cam.Camera != "FDSN:XX_CAM01_00_V_I_S" || !cam.CapturedAt.Equal(time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("%d %s", code, body)
	}
	if after := e.event(e.body("GET", "/v1/events/"+ev.ID, analyst)); after.Version != ev.Version {
		t.Fatalf("version %d", after.Version)
	}

	del := func(id, token string, body any) int {
		code, _, _ := e.do("DELETE", "/v1/events/"+ev.ID+"/files/"+id, token, body)
		return code
	}
	why := map[string]string{"reason": "wrong event"}
	if code := del(cam.ID, analyst, why); code != 403 {
		t.Fatalf("another's file: %d", code)
	}
	if code := del(f.ID, analyst, map[string]string{"reason": " "}); code != 400 {
		t.Fatalf("no reason: %d", code)
	}
	if code := del(f.ID, seismo, why); code != 204 {
		t.Fatalf("reviewer: %d", code)
	}
	if code := del(f.ID, seismo, why); code != 404 {
		t.Fatalf("again: %d", code)
	}
	if n := e.contents(); n != 1 {
		t.Fatalf("%d contents", n)
	}

	if code, _, b := e.do("DELETE", "/v1/events/"+ev.ID, seismo, nil, "If-Match", etag(ev.Version)); code != 200 {
		t.Fatalf("%d %s", code, b)
	}
	if code, _, _ := e.upload(ev.ID, seismo, "image/jpeg", named("d.jpg"), testJPEG(30)); code != 404 {
		t.Fatalf("deleted event: %d", code)
	}
}

func (e *env) body(method, path, token string) []byte {
	_, _, b := e.do(method, path, token, nil)
	return b
}

func TestEventFileRefusals(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-07-01T00:00:00Z", "VTB"))
	ev := e.event(b)
	jpg := testJPEG(1)
	with := func(k, v string) url.Values {
		q := named("a.jpg")
		q.Set(k, v)
		return q
	}
	for name, c := range map[string]struct {
		ct   string
		q    url.Values
		body []byte
		want int
	}{
		"video":            {"video/mp4", named("a.mp4"), []byte("\x00\x00\x00\x18ftypmp42...."), 415},
		"not a picture":    {"image/jpeg", named("a.jpg"), []byte("<html></html>"), 415},
		"page":             {"text/html", named("a.html"), []byte("<html></html>"), 415},
		"empty":            {"text/plain", named("a.txt"), nil, 400},
		"no name":          {"image/jpeg", url.Values{}, jpg, 400},
		"path in name":     {"image/jpeg", named("../a.jpg"), jpg, 400},
		"control in name":  {"image/jpeg", named("a\n.jpg"), jpg, 400},
		"future":           {"image/jpeg", with("captured_at", "2999-01-01T00:00:00Z"), jpg, 400},
		"camera, no time":  {"image/jpeg", with("camera", "FDSN:XX_CAM01_00_V_I_S"), jpg, 400},
		"too large":        {"text/plain", named("a.txt"), bytes.Repeat([]byte("a"), maxFileBytes+1), 413},
		"as large as fits": {"text/plain", named("a.txt"), bytes.Repeat([]byte("a"), maxFileBytes), 201},
	} {
		if code, _, body := e.upload(ev.ID, analyst, c.ct, c.q, c.body); code != c.want {
			t.Errorf("%s: %d %.200s", name, code, body)
		}
	}
	for i := len(e.files(ev.ID, analyst).Files); i < maxEventFiles; i++ {
		if code, _, body := e.upload(ev.ID, analyst, "text/plain", named("n.txt"), fmt.Append(nil, i)); code != 201 {
			t.Fatalf("%d %s", code, body)
		}
	}
	if code, _, _ := e.upload(ev.ID, analyst, "text/plain", named("n.txt"), []byte("one more")); code != 409 {
		t.Fatalf("past the limit: %d", code)
	}
}

func TestCopiedEventKeepsFiles(t *testing.T) {
	e := setup(t)
	_, _, b := e.do("POST", "/v1/events", analyst, input("2026-07-01T00:00:00Z", "VTB"))
	ev := e.event(b)
	_, f, _ := e.upload(ev.ID, analyst, "application/pdf", named("report.pdf"), []byte("%PDF-1.7 x"))
	if code, _, b := e.do("POST", "/v1/catalogues", analyst, map[string]any{"id": "study", "display_name": "Study", "kind": "research"}); code != 201 {
		t.Fatalf("%d %s", code, b)
	}
	code, _, b := e.do("POST", "/v1/catalogues/study/copy", analyst, map[string]any{"events": []string{ev.ID}})
	var made struct{ Created []string }
	if err := json.Unmarshal(b, &made); code != 201 || err != nil || len(made.Created) != 1 {
		t.Fatalf("%d %s", code, b)
	}
	l := e.files(made.Created[0], analyst)
	if len(l.Files) != 1 || l.Files[0].Filename != "report.pdf" || l.Files[0].ID == f.ID || e.contents() != 1 {
		t.Fatalf("%+v", l)
	}
	if code, _, _ := e.do("GET", "/v1/events/"+made.Created[0]+"/files", viewer, nil); code != 404 {
		t.Fatalf("not a member: %d", code)
	}
	if code, _, _ := e.do("DELETE", "/v1/events/"+ev.ID+"/files/"+f.ID, analyst, map[string]string{"reason": "x"}); code != 204 {
		t.Fatalf("remove: %d", code)
	}
	if code, _, got := e.do("GET", "/v1/events/"+made.Created[0]+"/files/"+l.Files[0].ID+"/content", analyst, nil); code != 200 || string(got) != "%PDF-1.7 x" {
		t.Fatalf("%d %s", code, got)
	}
}
