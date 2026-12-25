// Package archive stores and reads waveform records (miniSEED 3) behind one interface:
//
//   - SDS: files on a local or shared filesystem (shared/sds), for development and single-node installs.
//   - S3: immutable objects in an S3-compatible store (Ceph RGW in production) with an index in ClickHouse.
//
// Both keep the same guarantee: a record's identity is (stream, start, sample count, CRC), each distinct record is
// stored once however often it is delivered, and a different record for the same stream, start and sample count is
// a conflict that is kept and counted, never dropped.
package archive

import (
	"context"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
	"github.com/openkaldera/kaldera/shared/sds"
)

// Stats counts what Add did, cumulatively.
type Stats struct {
	Added      int64
	Duplicates int64
	Conflicts  int64
	Truncated  int64 // SDS only: torn tails repaired on open
	Objects    int64 // S3 only: objects written
}

// Store is a waveform archive.
type Store interface {
	// Add stores records. When it returns nil, every record is durable and the caller may acknowledge it upstream.
	Add(ctx context.Context, records [][]byte) error
	// ReadRange returns the distinct records of one stream that overlap [start, end], sorted by start time.
	ReadRange(ctx context.Context, sid string, start, end time.Time) ([]*mseed3.Record, error)
	Stats() Stats
	Close() error
}

// SDS is the filesystem backend.
type SDS struct {
	root string
	arc  *sds.Archive
}

// OpenSDS opens an SDS archive rooted at dir.
func OpenSDS(dir string) (*SDS, error) {
	a, err := sds.Open(dir, 0)
	if err != nil {
		return nil, err
	}
	return &SDS{root: dir, arc: a}, nil
}

// Add appends records and fsyncs them.
func (s *SDS) Add(_ context.Context, records [][]byte) error {
	for _, r := range records {
		if _, err := s.arc.Add(r); err != nil {
			return err
		}
	}
	return s.arc.Sync()
}

// ReadRange reads from the day files.
func (s *SDS) ReadRange(_ context.Context, sid string, start, end time.Time) ([]*mseed3.Record, error) {
	return sds.ReadRange(s.root, sid, start, end)
}

func (s *SDS) Stats() Stats {
	st := s.arc.Stats()
	return Stats{Added: st.Added, Duplicates: st.Duplicates, Conflicts: st.Conflicts, Truncated: st.Truncated}
}

// Close syncs and closes open files.
func (s *SDS) Close() error { return s.arc.Close() }
