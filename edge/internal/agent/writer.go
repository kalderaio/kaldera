package agent

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/driver"
	"github.com/openkaldera/kaldera/edge/internal/buffer"
	"github.com/openkaldera/kaldera/shared/durable"
)

const sequencesFile = "sequences.json"

// writer is the one way readings enter the buffer, for drivers and for local programs alike.
type writer struct {
	mu   sync.Mutex
	seq  *sequencer
	log  *buffer.Log
	path string
}

// write numbers, appends and records the last sequence per channel. A channel a program pushes rarely may have its
// last reading in a segment already uploaded and trimmed, so the buffer alone cannot say where it stopped.
func (w *writer) write(frames []driver.Frame) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	frames = w.seq.number(frames)
	if len(frames) == 0 {
		return 0, nil
	}
	payloads := make([][]byte, 0, len(frames))
	for _, f := range frames {
		b, err := json.Marshal(f.Observation)
		if err != nil {
			return 0, err
		}
		payloads = append(payloads, b)
	}
	if _, err := w.log.Append(payloads...); err != nil {
		return 0, err
	}
	return len(frames), durable.WriteJSON(w.path, w.seq.snapshot())
}

// loadSequences merges the recorded sequences with the buffer's: the larger wins, so neither can cause reuse.
func loadSequences(dataDir string, log *buffer.Log) (map[string]uint64, error) {
	last, err := recoverSequences(log)
	if err != nil {
		return nil, err
	}
	var saved map[string]uint64
	if err := durable.ReadJSON(filepath.Join(dataDir, sequencesFile), &saved); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	for ch, n := range saved {
		if n > last[ch] {
			last[ch] = n
		}
	}
	return last, nil
}

// unknownChannels lists the channels a station is not registered for; empty when it accepts any.
func (w *writer) unknownChannels(obs []wire.Observation) []string {
	w.seq.mu.Lock()
	defer w.seq.mu.Unlock()
	if len(w.seq.allowed) == 0 {
		return nil
	}
	var out []string
	seen := map[string]bool{}
	for _, o := range obs {
		if !w.seq.allowed[o.ChannelID] && !seen[o.ChannelID] {
			seen[o.ChannelID] = true
			out = append(out, o.ChannelID)
		}
	}
	return out
}
