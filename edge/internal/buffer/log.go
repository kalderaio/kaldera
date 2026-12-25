// Package buffer is the agent's durable store-and-forward log.
//
// Records are appended to segment files. Each record is [len uint32][crc32c uint32][payload].
// Append fsyncs before it returns, so a record the caller saw succeed survives a power cut.
// On open, a torn record at the tail of the last segment is truncated. A record that fails its
// checksum in an earlier segment is reported as corruption, never skipped silently.
//
// The uplink reads from a cursor and calls Ack once the cloud has accepted a batch. The cursor is
// persisted atomically. Segments wholly before the cursor are deleted.
package buffer

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
)

const (
	headerSize  = 8
	maxRecord   = 16 << 20
	segSuffix   = ".seg"
	cursorName  = "cursor.json"
	firstSegID  = 1
	defaultSeg  = 64 << 20
	fileMode    = 0o644
	dirMode     = 0o755
	cursorPerms = 0o644
)

var crcTable = crc32.MakeTable(crc32.Castagnoli)

// ErrCorrupt means a record in a sealed segment failed its checksum.
var ErrCorrupt = errors.New("buffer: corrupt record")

// Pos is a position in the log: a segment id and a byte offset of a record header.
type Pos struct {
	Seg uint64 `json:"seg"`
	Off int64  `json:"off"`
}

// Less reports whether p comes before q.
func (p Pos) Less(q Pos) bool {
	return p.Seg < q.Seg || (p.Seg == q.Seg && p.Off < q.Off)
}

// Record is one payload read from the log and the position just after it.
type Record struct {
	Payload []byte
	Next    Pos
}

// Log is a durable append-only log with an acknowledgement cursor.
type Log struct {
	dir     string
	segMax  int64
	mu      sync.Mutex
	active  *os.File
	activeN uint64
	size    int64 // bytes in the active segment
	end     Pos   // position after the last durable record
	cursor  Pos   // acknowledged position
}

// Open opens or creates a log in dir. segMax caps a segment's size; zero uses the default.
func Open(dir string, segMax int64) (*Log, error) {
	if segMax <= 0 {
		segMax = defaultSeg
	}
	if err := os.MkdirAll(dir, dirMode); err != nil {
		return nil, err
	}
	ids, err := listSegments(dir)
	if err != nil {
		return nil, err
	}
	if len(ids) == 0 {
		ids = []uint64{firstSegID}
		if err := createSegment(dir, firstSegID); err != nil {
			return nil, err
		}
	}
	last := ids[len(ids)-1]
	off, err := scanTail(segPath(dir, last))
	if err != nil {
		return nil, err
	}

	f, err := os.OpenFile(segPath(dir, last), os.O_RDWR, fileMode)
	if err != nil {
		return nil, err
	}
	if err := f.Truncate(off); err != nil {
		f.Close()
		return nil, err
	}
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		f.Close()
		return nil, err
	}

	l := &Log{
		dir:     dir,
		segMax:  segMax,
		active:  f,
		activeN: last,
		size:    off,
		end:     Pos{Seg: last, Off: off},
		cursor:  Pos{Seg: ids[0], Off: 0},
	}
	if err := l.loadCursor(); err != nil {
		f.Close()
		return nil, err
	}
	if l.end.Less(l.cursor) {
		f.Close()
		return nil, fmt.Errorf("buffer: cursor %+v is past end %+v", l.cursor, l.end)
	}
	return l, nil
}

// Append writes payloads as one group: one write, one fsync. A group is never split across segments,
// so the active segment always holds the latest group in full. It returns the position after the group.
func (l *Log) Append(payloads ...[]byte) (Pos, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	var total int64
	for _, p := range payloads {
		if len(p) == 0 || len(p) > maxRecord {
			return Pos{}, fmt.Errorf("buffer: payload size %d out of range", len(p))
		}
		total += int64(headerSize + len(p))
	}
	if len(payloads) == 0 {
		return l.end, nil
	}
	if l.size > 0 && l.size+total > l.segMax {
		if err := l.rotate(); err != nil {
			return Pos{}, err
		}
	}

	buf := make([]byte, 0, total)
	for _, p := range payloads {
		var hdr [headerSize]byte
		binary.LittleEndian.PutUint32(hdr[0:4], uint32(len(p)))
		binary.LittleEndian.PutUint32(hdr[4:8], crc32.Checksum(p, crcTable))
		buf = append(buf, hdr[:]...)
		buf = append(buf, p...)
	}
	if _, err := l.active.Write(buf); err != nil {
		// Put the file back where the last durable record ends, so a retry starts clean.
		_ = l.active.Truncate(l.size)
		_, _ = l.active.Seek(l.size, io.SeekStart)
		return Pos{}, fmt.Errorf("buffer: write: %w", err)
	}
	if err := l.active.Sync(); err != nil {
		_ = l.active.Truncate(l.size)
		_, _ = l.active.Seek(l.size, io.SeekStart)
		return Pos{}, fmt.Errorf("buffer: fsync: %w", err)
	}
	l.size += total
	l.end = Pos{Seg: l.activeN, Off: l.size}
	return l.end, nil
}

// ActiveStart returns the start of the active segment. Its records include the most recent group,
// so reading from here recovers the latest state the log holds.
func (l *Log) ActiveStart() Pos {
	l.mu.Lock()
	defer l.mu.Unlock()
	return Pos{Seg: l.activeN, Off: 0}
}

// ReadFrom returns up to max records starting at from. It returns an empty slice when from is at the end.
func (l *Log) ReadFrom(from Pos, max int) ([]Record, error) {
	l.mu.Lock()
	end := l.end
	l.mu.Unlock()

	var out []Record
	pos := from
	var f *os.File
	var openID uint64
	defer func() {
		if f != nil {
			f.Close()
		}
	}()

	for len(out) < max && pos.Less(end) {
		if f == nil || openID != pos.Seg {
			if f != nil {
				f.Close()
				f = nil
			}
			var err error
			f, err = os.Open(segPath(l.dir, pos.Seg))
			if err != nil {
				return out, err
			}
			openID = pos.Seg
		}
		hdr := make([]byte, headerSize)
		n, err := f.ReadAt(hdr, pos.Off)
		if n == 0 && pos.Seg < end.Seg && errors.Is(err, io.EOF) {
			// Sealed segment fully read: continue with the next one.
			pos = Pos{Seg: pos.Seg + 1, Off: 0}
			continue
		}
		if n < headerSize {
			return out, fmt.Errorf("%w: short header at %+v", ErrCorrupt, pos)
		}
		plen := binary.LittleEndian.Uint32(hdr[0:4])
		want := binary.LittleEndian.Uint32(hdr[4:8])
		if plen == 0 || plen > maxRecord {
			return out, fmt.Errorf("%w: bad length %d at %+v", ErrCorrupt, plen, pos)
		}
		payload := make([]byte, plen)
		if _, err := f.ReadAt(payload, pos.Off+headerSize); err != nil {
			return out, fmt.Errorf("%w: short payload at %+v: %v", ErrCorrupt, pos, err)
		}
		if crc32.Checksum(payload, crcTable) != want {
			return out, fmt.Errorf("%w: checksum mismatch at %+v", ErrCorrupt, pos)
		}
		next := Pos{Seg: pos.Seg, Off: pos.Off + headerSize + int64(plen)}
		out = append(out, Record{Payload: payload, Next: next})
		pos = next
	}
	return out, nil
}

// Ack moves the cursor to next, persists it, and deletes segments that are wholly acknowledged.
func (l *Log) Ack(next Pos) error {
	l.mu.Lock()
	defer l.mu.Unlock()

	if next.Less(l.cursor) {
		return fmt.Errorf("buffer: ack %+v moves cursor backwards from %+v", next, l.cursor)
	}
	if l.end.Less(next) {
		return fmt.Errorf("buffer: ack %+v is past end %+v", next, l.end)
	}
	if err := writeCursor(l.dir, next); err != nil {
		return err
	}
	l.cursor = next
	return l.trimLocked()
}

// Cursor returns the acknowledged position.
func (l *Log) Cursor() Pos {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.cursor
}

// End returns the position after the last durable record.
func (l *Log) End() Pos {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.end
}

// Pending returns the number of unacknowledged bytes, measured from the cursor to the end.
func (l *Log) Pending() (int64, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.pendingLocked()
}

// DropOldest moves the cursor past the oldest sealed segments until at most max bytes are pending, as though they
// had been acknowledged, and returns the bytes dropped. The active segment is never dropped, so a log meant to be
// capped this way needs a segment size well under max.
func (l *Log) DropOldest(max int64) (int64, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	pending, err := l.pendingLocked()
	if err != nil {
		return 0, err
	}
	var dropped int64
	next := l.cursor
	for pending-dropped > max && next.Seg < l.activeN {
		st, err := os.Stat(segPath(l.dir, next.Seg))
		if err != nil {
			return 0, err
		}
		dropped += st.Size() - next.Off
		next = Pos{Seg: next.Seg + 1}
	}
	if dropped == 0 {
		return 0, nil
	}
	if err := writeCursor(l.dir, next); err != nil {
		return 0, err
	}
	l.cursor = next
	return dropped, l.trimLocked()
}

func (l *Log) pendingLocked() (int64, error) {
	if l.cursor.Seg == l.end.Seg {
		return l.end.Off - l.cursor.Off, nil
	}
	var total int64
	for id := l.cursor.Seg; id <= l.end.Seg; id++ {
		st, err := os.Stat(segPath(l.dir, id))
		if err != nil {
			return 0, err
		}
		switch id {
		case l.cursor.Seg:
			total += st.Size() - l.cursor.Off
		case l.end.Seg:
			total += l.end.Off
		default:
			total += st.Size()
		}
	}
	return total, nil
}

// Close flushes and closes the active segment.
func (l *Log) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.active == nil {
		return nil
	}
	err := l.active.Sync()
	if cerr := l.active.Close(); err == nil {
		err = cerr
	}
	l.active = nil
	return err
}

func (l *Log) rotate() error {
	if err := l.active.Sync(); err != nil {
		return err
	}
	if err := l.active.Close(); err != nil {
		return err
	}
	next := l.activeN + 1
	if err := createSegment(l.dir, next); err != nil {
		return err
	}
	f, err := os.OpenFile(segPath(l.dir, next), os.O_RDWR, fileMode)
	if err != nil {
		return err
	}
	l.active = f
	l.activeN = next
	l.size = 0
	return nil
}

func (l *Log) trimLocked() error {
	ids, err := listSegments(l.dir)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if id >= l.cursor.Seg || id == l.activeN {
			continue
		}
		if err := os.Remove(segPath(l.dir, id)); err != nil {
			return err
		}
	}
	return nil
}

func (l *Log) loadCursor() error {
	b, err := os.ReadFile(filepath.Join(l.dir, cursorName))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var c Pos
	if err := json.Unmarshal(b, &c); err != nil {
		return fmt.Errorf("buffer: cursor file: %w", err)
	}
	l.cursor = c
	return nil
}

// writeCursor writes the cursor with a temp file, fsync, rename, and directory fsync.
func writeCursor(dir string, p Pos) error {
	b, err := json.Marshal(p)
	if err != nil {
		return err
	}
	final := filepath.Join(dir, cursorName)
	tmp := final + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, cursorPerms)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, final); err != nil {
		return err
	}
	return syncDir(dir)
}

// scanTail returns the offset just after the last valid record in a segment.
//
// Bytes after that offset are a torn write from a crash and Open drops them. Only the last record
// may be torn: if a record fails its checksum while more bytes follow it, the damage is in the middle
// of the log, and dropping the bytes after it would silently lose valid records. That is reported as ErrCorrupt.
func scanTail(path string) (int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	size := st.Size()

	var off int64
	hdr := make([]byte, headerSize)
	for {
		n, err := f.ReadAt(hdr, off)
		if n < headerSize {
			if err != nil && !errors.Is(err, io.EOF) {
				return 0, err
			}
			return off, nil
		}
		plen := binary.LittleEndian.Uint32(hdr[0:4])
		want := binary.LittleEndian.Uint32(hdr[4:8])
		if plen == 0 || plen > maxRecord {
			return off, nil
		}
		end := off + headerSize + int64(plen)
		if end > size {
			return off, nil // payload cut short: torn tail
		}
		payload := make([]byte, plen)
		if _, err := f.ReadAt(payload, off+headerSize); err != nil && !errors.Is(err, io.EOF) {
			return 0, err
		}
		if crc32.Checksum(payload, crcTable) != want {
			if end == size {
				return off, nil // the last record is damaged: treat it as torn
			}
			return 0, fmt.Errorf("%w: checksum mismatch at offset %d in %s with %d bytes after it",
				ErrCorrupt, off, filepath.Base(path), size-end)
		}
		off = end
	}
}

func createSegment(dir string, id uint64) error {
	f, err := os.OpenFile(segPath(dir, id), os.O_CREATE|os.O_EXCL|os.O_WRONLY, fileMode)
	if err != nil {
		if errors.Is(err, os.ErrExist) {
			return nil
		}
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return syncDir(dir)
}

func listSegments(dir string) ([]uint64, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var ids []uint64
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, segSuffix) {
			continue
		}
		id, err := strconv.ParseUint(strings.TrimSuffix(name, segSuffix), 16, 64)
		if err != nil {
			continue
		}
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids, nil
}

func segPath(dir string, id uint64) string {
	return filepath.Join(dir, fmt.Sprintf("%016x%s", id, segSuffix))
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
