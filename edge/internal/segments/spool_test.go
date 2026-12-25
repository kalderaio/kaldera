package segments

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

var errPermanent = errors.New("refused for good")

func TestSpoolDrainsInOrderAndSetsRefusedFilesAside(t *testing.T) {
	s := &Spool{Dir: t.TempDir()}
	t0 := time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC)
	for _, sid := range []string{"A", "BAD", "C"} {
		if err := s.Put(sid, t0, t0.Add(time.Minute), "text/plain", strings.NewReader("data "+sid)); err != nil {
			t.Fatal(err)
		}
	}
	var got []string
	up := func(_ context.Context, sid string, _, _ time.Time, _, _ string, body io.Reader, _ int64) error {
		if sid == "BAD" {
			return errPermanent
		}
		b, _ := io.ReadAll(body)
		got = append(got, string(b))
		return nil
	}
	n, err := s.Drain(context.Background(), up, func(err error) bool { return errors.Is(err, errPermanent) })
	if err != nil || n != 2 || strings.Join(got, ",") != "data A,data C" {
		t.Fatalf("drain: %d %v %v", n, err, got)
	}
	rejected, _ := filepath.Glob(filepath.Join(s.Dir, "rejected", "*.seg"))
	left, _ := filepath.Glob(filepath.Join(s.Dir, "*.seg"))
	if len(rejected) != 1 || len(left) != 0 {
		t.Fatalf("rejected %v, left %v", rejected, left)
	}
}

func TestSpoolKeepsFilesWhenTheLinkIsDown(t *testing.T) {
	s := &Spool{Dir: t.TempDir()}
	t0 := time.Now()
	_ = s.Put("A", t0, t0.Add(time.Second), "", strings.NewReader("x"))
	down := func(context.Context, string, time.Time, time.Time, string, string, io.Reader, int64) error {
		return errors.New("no route to host")
	}
	if _, err := s.Drain(context.Background(), down, func(error) bool { return false }); err == nil {
		t.Fatal("a failed upload was reported as done")
	}
	if left, _ := filepath.Glob(filepath.Join(s.Dir, "*.seg")); len(left) != 1 {
		t.Fatal("the file was lost")
	}
}

func TestSpoolRefusesWhenFull(t *testing.T) {
	s := &Spool{Dir: t.TempDir(), MaxBytes: 10}
	t0 := time.Now()
	if err := s.Put("A", t0, t0.Add(time.Second), "", strings.NewReader("0123456789ABC")); !errors.Is(err, ErrSpoolFull) {
		t.Fatalf("got %v", err)
	}
	if left, _ := os.ReadDir(s.Dir); len(left) != 0 {
		t.Fatalf("a refused file left %d entries behind", len(left))
	}
}
