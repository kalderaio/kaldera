package assistant

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sync"
	"time"
)

// sse writes server-sent events: "event: <name>" and one JSON object in "data", which also carries the name as type.
// Each write moves the write deadline on, so a turn may stream longer than the server's write timeout.
type sse struct {
	mu  sync.Mutex
	w   io.Writer
	rc  *http.ResponseController
	err error
}

const sseWriteWindow = 30 * time.Second

func startSSE(w http.ResponseWriter) *sse {
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	s := &sse{w: w, rc: http.NewResponseController(w)}
	s.flush()
	return s
}

func (s *sse) flush() {
	_ = s.rc.SetWriteDeadline(time.Now().Add(sseWriteWindow))
	if err := s.rc.Flush(); err != nil && s.err == nil {
		s.err = err
	}
}

// send writes one event. After a failed write (the person left) it writes nothing more.
func (s *sse) send(event string, data any) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return
	}
	_ = s.rc.SetWriteDeadline(time.Now().Add(sseWriteWindow))
	if _, err := io.WriteString(s.w, frame(event, data)); err != nil {
		s.err = err
		return
	}
	s.flush()
}

// ping keeps proxies from closing a quiet stream.
func (s *sse) ping() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return
	}
	if _, err := io.WriteString(s.w, ": ping\n\n"); err != nil {
		s.err = err
		return
	}
	s.flush()
}

// frame is one event as written on the wire.
func frame(event string, data any) string {
	b, err := json.Marshal(data)
	if err != nil {
		b = []byte("{}")
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(b, &m) != nil || m == nil {
		m = map[string]json.RawMessage{}
	}
	m["type"], _ = json.Marshal(event)
	b, _ = json.Marshal(m)
	return fmt.Sprintf("event: %s\ndata: %s\n\n", event, b)
}
