package segments

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/openkaldera/kaldera/shared/durable"
)

var ErrSpoolFull = errors.New("segments: spool full")

// Spool holds files handed over by programs on the station until the platform has stored them. A file and its
// description are both on disk before Put returns, so a power cut loses nothing that was accepted.
type Spool struct {
	Dir      string
	MaxBytes int64 // default 2 GiB
	mu       sync.Mutex
}

type spoolItem struct {
	SID         string    `json:"sid"`
	Start       time.Time `json:"start"`
	End         time.Time `json:"end"`
	ContentType string    `json:"content_type"`
	SHA256      string    `json:"sha256"`
	Size        int64     `json:"size"`
}

func (s *Spool) max() int64 {
	if s.MaxBytes > 0 {
		return s.MaxBytes
	}
	return 2 << 30
}

func (s *Spool) Put(sid string, start, end time.Time, contentType string, body io.Reader) error {
	if sid == "" || !end.After(start) {
		return errors.New("segments: a stream and a time range with end after start are required")
	}
	if err := os.MkdirAll(s.Dir, 0o750); err != nil {
		return err
	}
	used, err := s.Used()
	if err != nil {
		return err
	}
	room := s.max() - used
	if room <= 0 {
		return ErrSpoolFull
	}
	tmp, err := os.CreateTemp(s.Dir, ".in-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(body, room+1))
	if err == nil && n > room {
		err = ErrSpoolFull
	}
	if err == nil && n == 0 {
		err = errors.New("segments: empty file")
	}
	if err == nil {
		err = tmp.Sync()
	}
	if cerr := tmp.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	id := fmt.Sprintf("%020d-%s", time.Now().UnixNano(), randHex(4))
	if err := os.Rename(tmp.Name(), filepath.Join(s.Dir, id+".seg")); err != nil {
		return err
	}
	item := spoolItem{SID: sid, Start: start.UTC(), End: end.UTC(), ContentType: contentType, SHA256: hex.EncodeToString(h.Sum(nil)), Size: n}
	return durable.WriteJSON(filepath.Join(s.Dir, id+".json"), item)
}

// Used is the bytes waiting, rejected files included: they still take space until someone removes them.
func (s *Spool) Used() (int64, error) {
	var total int64
	err := filepath.WalkDir(s.Dir, func(_ string, d os.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if !d.IsDir() {
			if info, err := d.Info(); err == nil {
				total += info.Size()
			}
		}
		return nil
	})
	return total, err
}

// Drain uploads waiting files oldest first. A file the platform refuses for good moves to rejected/ so it does not
// block the rest; any other failure stops the pass, and the next pass retries.
func (s *Spool) Drain(ctx context.Context, up Uploader, permanent func(error) bool) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	metas, err := filepath.Glob(filepath.Join(s.Dir, "*.json"))
	if err != nil {
		return 0, err
	}
	sort.Strings(metas)
	sent := 0
	for _, meta := range metas {
		if ctx.Err() != nil {
			return sent, ctx.Err()
		}
		var it spoolItem
		if err := durable.ReadJSON(meta, &it); err != nil {
			return sent, err
		}
		data := strings.TrimSuffix(meta, ".json") + ".seg"
		f, err := os.Open(data)
		if err != nil {
			return sent, err
		}
		err = up(ctx, it.SID, it.Start, it.End, it.SHA256, it.ContentType, f, it.Size)
		f.Close()
		if err != nil && permanent != nil && permanent(err) {
			slog.Warn("segments: the platform refused a file; kept in rejected/", "sid", it.SID, "file", filepath.Base(data), "err", err)
			if err := s.reject(meta, data); err != nil {
				return sent, err
			}
			continue
		}
		if err != nil {
			return sent, err
		}
		_ = os.Remove(meta)
		_ = os.Remove(data)
		sent++
	}
	return sent, nil
}

func (s *Spool) reject(meta, data string) error {
	dir := filepath.Join(s.Dir, "rejected")
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return err
	}
	if err := os.Rename(data, filepath.Join(dir, filepath.Base(data))); err != nil {
		return err
	}
	return os.Rename(meta, filepath.Join(dir, filepath.Base(meta)))
}

func randHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}
