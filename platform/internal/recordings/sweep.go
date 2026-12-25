package recordings

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/segments"
)

// Segment is one stored file as the segment index has it.
type Segment struct {
	SID    string
	Start  time.Time
	End    time.Time
	Format string
	Size   int64
	SHA256 string
	Key    string
}

// Index is the segment index (ClickHouse segment_index).
type Index interface {
	// Streams are the camera streams (image and video formats) with their format.
	Streams(ctx context.Context) (map[string]string, error)
	// Segments are a stream's files with after < start <= before, oldest first.
	Segments(ctx context.Context, sid string, after, before time.Time, limit int) ([]Segment, error)
	Remove(ctx context.Context, sid, sha256 string, start time.Time) error
}

// Sweeper applies retention to camera files: cold moves, scheduled deletions and due deletions.
type Sweeper struct {
	Store    Store
	Index    Index
	Files    segments.Store
	Defaults Defaults
	Now      func() time.Time
}

const sweepBatch = 500

func (s *Sweeper) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}
	return time.Now().UTC()
}

type SweepResult struct {
	Cold, Scheduled, Deleted, Kept int
}

func (s *Sweeper) Sweep(ctx context.Context) (SweepResult, error) {
	var res SweepResult
	streams, err := s.Index.Streams(ctx)
	if err != nil {
		return res, err
	}
	overrides, err := s.Store.Overrides(ctx)
	if err != nil {
		return res, err
	}
	byID := map[string]*Override{}
	for i := range overrides {
		byID[overrides[i].SID] = &overrides[i]
	}
	_, tiered := s.Files.(*segments.Tiered)
	var errs []error
	for sid, format := range streams {
		class := ClassOf(format)
		base := s.Defaults.Policy(class, byID[sid])
		event := s.Defaults.Policy(ClassEvent, nil)
		kept, err := s.Store.KeptWindows(ctx, sid)
		if err != nil {
			return res, err
		}
		linked := func(g Segment) bool { return Overlaps(g.Start, g.End, kept) }
		if tiered {
			n, err := s.pass(ctx, sid, "cold", base.ColdAfterDays, func(g Segment) (bool, error) {
				if linked(g) {
					return false, nil
				}
				return moveCold(ctx, s.Files, g.Key)
			})
			res.Cold += n
			errs = append(errs, err)
			n, err = s.pass(ctx, sid, "cold-event", event.ColdAfterDays, func(g Segment) (bool, error) {
				if !linked(g) {
					return false, nil
				}
				return moveCold(ctx, s.Files, g.Key)
			})
			res.Cold += n
			errs = append(errs, err)
		}
		now := s.now()
		_, err = s.pass(ctx, sid, "delete", base.DeleteAfterDays, func(g Segment) (bool, error) {
			if linked(g) {
				return false, nil
			}
			added, err := s.Store.AddDeletion(ctx, Deletion{SID: sid, SHA256: g.SHA256, Key: g.Key, Start: g.Start, Size: g.Size,
				Class: class, Action: "delete", State: "pending", DueAt: now.AddDate(0, 0, s.Defaults.DeleteDelayDays), DecidedAt: now,
				By: "retention", Reason: fmt.Sprintf("older than %d days (%s)", base.DeleteAfterDays, class)})
			if err != nil || !added {
				return false, err
			}
			res.Scheduled++
			if tiered {
				if err := segments.MoveCold(ctx, s.Files, g.Key); err != nil {
					slog.Warn("recordings: could not move a file to the cold tier before its deletion", "sid", sid, "key", g.Key, "err", err)
				}
			}
			return true, nil
		})
		errs = append(errs, err)
	}
	d, k, err := s.deleteDue(ctx)
	res.Deleted, res.Kept = d, k
	errs = append(errs, err)
	return res, errors.Join(errs...)
}

// moveCold skips a file already gone (deleted by retention before its cold age, when an override puts deletion first).
func moveCold(ctx context.Context, st segments.Store, key string) (bool, error) {
	err := segments.MoveCold(ctx, st, key)
	if errors.Is(err, segments.ErrNotFound) {
		return false, nil
	}
	return err == nil, err
}

// pass walks a stream's files older than days from where the last pass stopped, applying fn; days 0 means never.
func (s *Sweeper) pass(ctx context.Context, sid, action string, days int, fn func(Segment) (bool, error)) (int, error) {
	if days <= 0 {
		return 0, nil
	}
	cutoff := s.now().AddDate(0, 0, -days)
	mark, err := s.Store.Mark(ctx, sid, action)
	if err != nil {
		return 0, err
	}
	n := 0
	for {
		segs, err := s.Index.Segments(ctx, sid, mark, cutoff, sweepBatch)
		if err != nil {
			return n, err
		}
		for _, g := range segs {
			acted, err := fn(g)
			if err != nil {
				return n, fmt.Errorf("%s %s %s: %w", action, sid, g.Key, err)
			}
			if acted {
				n++
			}
			mark = g.Start
		}
		if len(segs) > 0 {
			if err := s.Store.SetMark(ctx, sid, action, mark); err != nil {
				return n, err
			}
		}
		if len(segs) < sweepBatch {
			return n, nil
		}
	}
}

// deleteDue deletes scheduled files whose delay has passed, unless a kept clip window now covers them.
func (s *Sweeper) deleteDue(ctx context.Context) (deleted, kept int, err error) {
	now := s.now()
	due, err := s.Store.DueDeletions(ctx, now, sweepBatch)
	if err != nil {
		return 0, 0, err
	}
	for _, d := range due {
		ws, err := s.Store.KeptWindows(ctx, d.SID)
		if err != nil {
			return deleted, kept, err
		}
		done := now
		d.DoneAt = &done
		if Overlaps(d.Start, d.Start.Add(time.Second), ws) {
			d.State, d.Reason = "kept", d.Reason+"; now linked to a kept clip"
			kept++
		} else {
			if err := s.Files.Delete(ctx, d.Key); err != nil {
				return deleted, kept, err
			}
			if err := s.Index.Remove(ctx, d.SID, d.SHA256, d.Start); err != nil {
				return deleted, kept, err
			}
			d.State = "done"
			deleted++
			slog.Info("recordings: file deleted by retention", "sid", d.SID, "sha256", d.SHA256, "start", d.Start, "bytes", d.Size)
		}
		if err := s.Store.PutDeletion(ctx, d); err != nil {
			return deleted, kept, err
		}
	}
	return deleted, kept, nil
}

func (s *Sweeper) Run(ctx context.Context, every time.Duration) {
	for {
		_, err := s.Store.Exclusive(ctx, "retention", func(ctx context.Context) error {
			res, err := s.Sweep(ctx)
			if res != (SweepResult{}) {
				slog.Info("recordings: retention pass", "cold", res.Cold, "scheduled", res.Scheduled, "deleted", res.Deleted, "kept", res.Kept)
			}
			return err
		})
		if err != nil && ctx.Err() == nil {
			slog.Warn("recordings: retention pass", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

// Querier is the part of the ClickHouse client CHIndex needs.
type Querier interface {
	Query(ctx context.Context, sql string, params map[string]string) ([]byte, error)
	ExecParams(ctx context.Context, sql string, params map[string]string) error
}

type CHIndex struct{ CH Querier }

const chTime = "2006-01-02 15:04:05.000"

var shaPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (c CHIndex) Streams(ctx context.Context) (map[string]string, error) {
	raw, err := c.CH.Query(ctx, `SELECT sid, any(format) AS format FROM segment_index WHERE format IN ('jpeg', 'png', 'mp4') GROUP BY sid
		SETTINGS prefer_column_name_to_alias = 1`, nil)
	if err != nil {
		return nil, err
	}
	out := map[string]string{}
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var row struct{ SID, Format string }
		if json.Unmarshal(sc.Bytes(), &row) == nil {
			out[row.SID] = row.Format
		}
	}
	return out, sc.Err()
}

func (c CHIndex) Segments(ctx context.Context, sid string, after, before time.Time, limit int) ([]Segment, error) {
	raw, err := c.CH.Query(ctx, `SELECT sid, formatDateTime(start, '%Y-%m-%dT%H:%i:%S.%fZ') AS start,
		formatDateTime(end, '%Y-%m-%dT%H:%i:%S.%fZ') AS end, format, toString(size) AS size, sha256, key
		FROM segment_index FINAL WHERE sid = {sid:String} AND start > {after:DateTime64(3)} AND start <= {before:DateTime64(3)}
		ORDER BY start LIMIT {limit:UInt32} SETTINGS prefer_column_name_to_alias = 1`,
		map[string]string{"sid": sid, "after": after.UTC().Format(chTime), "before": before.UTC().Format(chTime), "limit": strconv.Itoa(limit)})
	if err != nil {
		return nil, err
	}
	var out []Segment
	sc := bufio.NewScanner(bytes.NewReader(raw))
	for sc.Scan() {
		var row struct{ SID, Start, End, Format, Size, SHA256, Key string }
		if err := json.Unmarshal(sc.Bytes(), &row); err != nil {
			return nil, err
		}
		g := Segment{SID: row.SID, Format: row.Format, SHA256: row.SHA256, Key: row.Key}
		g.Start, _ = time.Parse(time.RFC3339Nano, row.Start)
		g.End, _ = time.Parse(time.RFC3339Nano, row.End)
		g.Size, _ = strconv.ParseInt(row.Size, 10, 64)
		out = append(out, g)
	}
	return out, sc.Err()
}

// Remove deletes the index row (a lightweight delete; the file's bytes are already gone).
func (c CHIndex) Remove(ctx context.Context, sid, sha string, start time.Time) error {
	if !shaPattern.MatchString(sha) || !sidPattern.MatchString(sid) {
		return fmt.Errorf("recordings: refusing to delete %q %q", sid, sha)
	}
	return c.CH.ExecParams(ctx, `DELETE FROM segment_index WHERE sid = {sid:String} AND sha256 = {sha:String} AND start = {start:DateTime64(3)}`,
		map[string]string{"sid": sid, "sha": sha, "start": start.UTC().Format(chTime)})
}
