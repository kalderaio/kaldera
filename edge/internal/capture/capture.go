// Package capture records a Scream! TCP session to disk exactly as received, for the site survey:
// at least 48 hours of real packets, replayed later through screamsim and checked against Scream's own GCF files.
//
// A capture is a directory of segment files, one per hour, named capture-<UTC start>.kalcap. Each file is:
//
//	"KALCAP1\n"
//	records: type (1 byte) | arrival time, Unix nanoseconds (int64 LE) | length (uint32 LE) | payload
//
// Record types: 1 a framed packet (version 31 or 40, block included); 2 an event, a JSON object such as
// {"event":"connected","addr":"…","identify":"…"}; 3 raw bytes exactly as read from the socket. screamcap records
// raw bytes, so a wrong assumption about packet framing (the v31 length is not confirmed) cannot spoil a capture:
// framing is done when the capture is read. A segment is synced every few seconds and on
// rotation, so a crash loses seconds, not the capture. A truncated last record (power cut) is ignored on read.
package capture

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"
)

const magic = "KALCAP1\n"

// Record types.
const (
	TypePacket byte = 1
	TypeEvent  byte = 2
	TypeRaw    byte = 3
)

// maxPayload bounds a record; real packets are 1077 bytes at most.
const maxPayload = 1 << 20

// Record is one entry.
type Record struct {
	Type    byte
	At      time.Time
	Payload []byte
}

// Writer appends records to hourly segments in a directory.
type Writer struct {
	Dir      string
	Rotate   time.Duration // default 1h
	SyncEach time.Duration // default 2s

	f        *os.File
	w        *bufio.Writer
	opened   time.Time
	lastSync time.Time
	Bytes    int64
	Records  int64
}

func (w *Writer) open(at time.Time) error {
	if w.Rotate <= 0 {
		w.Rotate = time.Hour
	}
	if w.SyncEach <= 0 {
		w.SyncEach = 2 * time.Second
	}
	if err := os.MkdirAll(w.Dir, 0o750); err != nil {
		return err
	}
	name := filepath.Join(w.Dir, "capture-"+at.UTC().Format("20060102T150405.000000000Z")+".kalcap")
	f, err := os.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return err
	}
	w.f, w.w, w.opened, w.lastSync = f, bufio.NewWriterSize(f, 256<<10), at, at
	_, err = w.w.WriteString(magic)
	return err
}

// Write appends one record, rotating and syncing as configured.
func (w *Writer) Write(typ byte, at time.Time, payload []byte) error {
	if len(payload) > maxPayload {
		return fmt.Errorf("capture: record of %d bytes", len(payload))
	}
	if w.f != nil && at.Sub(w.opened) >= w.Rotate {
		if err := w.Close(); err != nil {
			return err
		}
	}
	if w.f == nil {
		if err := w.open(at); err != nil {
			return err
		}
	}
	var h [13]byte
	h[0] = typ
	binary.LittleEndian.PutUint64(h[1:], uint64(at.UnixNano()))
	binary.LittleEndian.PutUint32(h[9:], uint32(len(payload)))
	if _, err := w.w.Write(h[:]); err != nil {
		return err
	}
	if _, err := w.w.Write(payload); err != nil {
		return err
	}
	w.Bytes += int64(len(h) + len(payload))
	w.Records++
	if at.Sub(w.lastSync) >= w.SyncEach {
		w.lastSync = at
		return w.Sync()
	}
	return nil
}

// Event appends a JSON event.
func (w *Writer) Event(at time.Time, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return w.Write(TypeEvent, at, b)
}

// Sync flushes and fsyncs the current segment.
func (w *Writer) Sync() error {
	if w.f == nil {
		return nil
	}
	if err := w.w.Flush(); err != nil {
		return err
	}
	return w.f.Sync()
}

// Close syncs and closes the current segment.
func (w *Writer) Close() error {
	if w.f == nil {
		return nil
	}
	err := w.Sync()
	if cerr := w.f.Close(); err == nil {
		err = cerr
	}
	w.f = nil
	return err
}

// Files returns the segment files of a capture in time order. path is a directory or a single file.
func Files(path string) ([]string, error) {
	st, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if !st.IsDir() {
		return []string{path}, nil
	}
	files, err := filepath.Glob(filepath.Join(path, "capture-*.kalcap"))
	sort.Strings(files) // the names sort by start time
	return files, err
}

// ErrBadFile is returned for a file that is not a capture segment.
var ErrBadFile = errors.New("capture: not a capture segment")

// Read calls fn for every record of the capture at path, in order. It stops at the first error fn returns.
func Read(path string, fn func(Record) error) error {
	files, err := Files(path)
	if err != nil {
		return err
	}
	for _, name := range files {
		if err := readFile(name, fn); err != nil {
			return fmt.Errorf("%s: %w", filepath.Base(name), err)
		}
	}
	return nil
}

func readFile(name string, fn func(Record) error) error {
	f, err := os.Open(name)
	if err != nil {
		return err
	}
	defer f.Close()
	r := bufio.NewReaderSize(f, 256<<10)
	head := make([]byte, len(magic))
	if _, err := io.ReadFull(r, head); err != nil || string(head) != magic {
		return ErrBadFile
	}
	var h [13]byte
	for {
		if _, err := io.ReadFull(r, h[:]); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil // end, or a record cut short by a crash
			}
			return err
		}
		n := binary.LittleEndian.Uint32(h[9:])
		if n > maxPayload {
			return fmt.Errorf("capture: record of %d bytes; the file is damaged", n)
		}
		p := make([]byte, n)
		if _, err := io.ReadFull(r, p); err != nil {
			if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		if err := fn(Record{Type: h[0], At: time.Unix(0, int64(binary.LittleEndian.Uint64(h[1:]))).UTC(), Payload: p}); err != nil {
			return err
		}
	}
}
