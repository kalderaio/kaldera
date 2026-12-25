package programs

import (
	"bytes"
	"io"
	"os"
	"sync"
)

// rotLog is a program's stdout and stderr: at most max bytes in log, the ones before in log.1. Write errors are
// dropped so a full disk never stops the program.
type rotLog struct {
	path string
	max  int64

	mu   sync.Mutex
	f    *os.File
	size int64
}

func (l *rotLog) Write(b []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.f == nil {
		l.open()
	}
	if l.f != nil && l.size > 0 && l.size+int64(len(b)) > l.max {
		l.f.Close()
		_ = os.Rename(l.path, l.path+".1")
		l.open()
	}
	if l.f == nil {
		return len(b), nil
	}
	n, _ := l.f.Write(b)
	l.size += int64(n)
	return len(b), nil
}

func (l *rotLog) open() {
	l.f, l.size = nil, 0
	f, err := os.OpenFile(l.path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o640)
	if err != nil {
		return
	}
	l.f = f
	if fi, err := f.Stat(); err == nil {
		l.size = fi.Size()
	}
}

func (l *rotLog) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.f == nil {
		return nil
	}
	err := l.f.Close()
	l.f = nil
	return err
}

// lineTap passes a program's output on to w and hands each complete line to emit; a line longer than maxLine is
// handed over in pieces.
type lineTap struct {
	w       io.Writer
	emit    func(line []byte)
	maxLine int
	buf     []byte
}

func (t *lineTap) Write(b []byte) (int, error) {
	n, err := t.w.Write(b)
	t.buf = append(t.buf, b...)
	start := 0
	for {
		i := bytes.IndexByte(t.buf[start:], '\n')
		if i < 0 {
			break
		}
		t.emit(t.buf[start : start+i])
		start += i + 1
	}
	for len(t.buf)-start > t.maxLine {
		t.emit(t.buf[start : start+t.maxLine])
		start += t.maxLine
	}
	t.buf = append(t.buf[:0], t.buf[start:]...)
	return n, err
}

// flush hands over a last line that ended without a newline.
func (t *lineTap) flush() {
	if len(t.buf) > 0 {
		t.emit(t.buf)
		t.buf = t.buf[:0]
	}
}
