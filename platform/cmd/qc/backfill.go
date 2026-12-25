package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/platform/internal/ppsd"
	"github.com/openkaldera/kaldera/platform/internal/qc"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// The noise backfill computes the PSD segments missing from qc_psd over the last days from the archive, read
// through FDSN dataselect as the service's own principal. An operator starts it from the QC tuning; only the leader
// runs it, one chunk of one channel at a time with a pause between, and skips the half hours already stored. After
// each chunk it saves its cursor, so a restart or a new leader carries on from there.

// recordFetcher returns a channel's archived records overlapping [start, end).
type recordFetcher func(ctx context.Context, sid string, start, end time.Time) ([]*mseed3.Record, error)

type backfillSegments interface {
	Insert(ctx context.Context, segs []ppsd.Segment) error
	Starts(ctx context.Context, sid string, from, to time.Time) ([]time.Time, error)
}

type backfiller struct {
	jobs    qc.BackfillStore
	fetch   recordFetcher // nil: no archive configured, backfill unavailable
	inv     func() *inventory.Inventory
	cfg     func() ppsd.Config
	store   backfillSegments
	leader  func() bool
	maxDays int
	chunk   time.Duration
	pause   time.Duration
	retries int // consecutive failed runs before the job is marked failed
	now     func() time.Time
	strikes int
}

const backfillMaxRetries = 10

// window is what a backfill of the last days covers: whole half hours, ending an hour before the live tracker's
// open hour.
func backfillWindow(now time.Time, days int) (time.Time, time.Time) {
	to := now.UTC().Truncate(ppsd.Half).Add(-ppsd.SegmentLength)
	return to.Add(-time.Duration(days) * 24 * time.Hour), to
}

func (b *backfiller) loop(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if b.fetch != nil && b.leader() {
				b.step(ctx)
			}
		}
	}
}

// step runs the active job, if any, until it ends, is cancelled, or this replica stops leading.
func (b *backfiller) step(ctx context.Context) {
	j, err := b.jobs.Active(ctx)
	if err != nil || j == nil {
		return
	}
	err = b.run(ctx, *j)
	switch {
	case err == nil:
		b.strikes = 0
	case ctx.Err() != nil:
	default:
		b.strikes++
		slog.Warn("noise backfill paused; will retry", "job", j.ID, "attempt", b.strikes, "err", err)
		if cur, _ := b.jobs.Active(ctx); cur != nil && cur.ID == j.ID {
			cur.Error = err.Error()
			if b.strikes >= b.retries {
				at := b.now().UTC()
				cur.State, cur.FinishedAt = qc.BackfillFailed, &at
				b.strikes = 0
			}
			_, _ = b.jobs.Save(ctx, *cur)
		}
	}
}

var errStopped = errors.New("stopped")

func (b *backfiller) run(ctx context.Context, j qc.BackfillJob) error {
	inv := b.inv()
	if inv == nil {
		return errors.New("no inventory yet")
	}
	save := func() error {
		ok, err := b.jobs.Save(ctx, j)
		if err != nil {
			return err
		}
		if !ok {
			return errStopped
		}
		return nil
	}
	if j.State == qc.BackfillQueued {
		at := b.now().UTC()
		j.State, j.StartedAt = qc.BackfillRunning, &at
	}
	sids := ppsd.Backfillable(inv, j.From, j.To)
	j.Channels = len(sids)
	if err := save(); err != nil {
		return ignoreStopped(err)
	}
	cfg := b.cfg()
	for i, sid := range sids {
		if j.Cursor != "" && sid < j.Cursor {
			continue
		}
		from := j.From
		if sid == j.Cursor && j.CursorAt != nil {
			from = *j.CursorAt
		}
		j.ChannelsDone = i
		stored, err := b.store.Starts(ctx, sid, j.From, j.To)
		if err != nil {
			return fmt.Errorf("read stored segments: %w", err)
		}
		have := map[int64]bool{}
		for _, s := range stored {
			have[s.Unix()] = true
		}
		for c := from; c.Before(j.To); c = c.Add(b.chunk) {
			if ctx.Err() != nil || !b.leader() {
				return ctx.Err()
			}
			end := c.Add(b.chunk)
			if end.After(j.To) {
				end = j.To
			}
			missing := false
			for h := c; h.Before(end); h = h.Add(ppsd.Half) {
				missing = missing || !have[h.Unix()]
			}
			if missing {
				recs, err := b.fetch(ctx, sid, c, end.Add(ppsd.Half))
				if err != nil {
					return fmt.Errorf("%s from %s: %w", sid, c.Format(time.RFC3339), err)
				}
				var segs []ppsd.Segment
				for _, s := range ppsd.Compute(inv, cfg, recs, c, end) {
					if !have[s.Start.Unix()] {
						segs = append(segs, s)
					}
				}
				if err := b.store.Insert(ctx, segs); err != nil {
					return fmt.Errorf("store segments: %w", err)
				}
				j.Segments += int64(len(segs))
			}
			next := end
			j.Cursor, j.CursorAt, j.Error = sid, &next, ""
			if err := save(); err != nil {
				return ignoreStopped(err)
			}
			b.strikes = 0
			if missing && b.pause > 0 {
				select {
				case <-ctx.Done():
					return ctx.Err()
				case <-time.After(b.pause):
				}
			}
		}
		j.ChannelsDone = i + 1
	}
	at := b.now().UTC()
	j.State, j.FinishedAt, j.ChannelsDone = qc.BackfillDone, &at, len(sids)
	slog.Info("noise backfill done", "job", j.ID, "channels", len(sids), "segments", j.Segments)
	return ignoreStopped(save())
}

func ignoreStopped(err error) error {
	if errors.Is(err, errStopped) {
		return nil
	}
	return err
}

// dataselectFetcher reads miniSEED 3 records from FDSN dataselect with the service token in tokenFile, read on every
// request.
func dataselectFetcher(base, tokenFile string, client *http.Client) recordFetcher {
	return func(ctx context.Context, sid string, start, end time.Time) ([]*mseed3.Record, error) {
		c, err := mseed3.ParseSID(sid)
		if err != nil {
			return nil, err
		}
		if len(c.Channel) != 3 {
			return nil, fmt.Errorf("%s: dataselect needs a three-character channel", sid)
		}
		loc := c.Location
		if loc == "" {
			loc = "--"
		}
		q := url.Values{"net": {c.Network}, "sta": {c.Station}, "loc": {loc}, "cha": {c.Channel}, "format": {"miniseed3"}, "nodata": {"404"},
			"starttime": {start.UTC().Format("2006-01-02T15:04:05")}, "endtime": {end.UTC().Format("2006-01-02T15:04:05")}}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(base, "/")+"/fdsnws/dataselect/1/query?"+q.Encode(), nil)
		if err != nil {
			return nil, err
		}
		tok, err := os.ReadFile(tokenFile)
		if err != nil {
			return nil, fmt.Errorf("service token: %w", err)
		}
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(tok)))
		res, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		defer res.Body.Close()
		if res.StatusCode == http.StatusNotFound || res.StatusCode == http.StatusNoContent {
			return nil, nil
		}
		if res.StatusCode != http.StatusOK {
			return nil, fmt.Errorf("dataselect: %s", res.Status)
		}
		body, err := io.ReadAll(io.LimitReader(res.Body, 512<<20))
		if err != nil {
			return nil, err
		}
		var out []*mseed3.Record
		for off := 0; off < len(body); {
			rec, n, err := mseed3.Decode(body[off:])
			if err != nil {
				return nil, fmt.Errorf("dataselect record at byte %d: %w", off, err)
			}
			if rec.SID == sid && len(rec.Samples) > 0 {
				out = append(out, rec)
			}
			off += n
		}
		return out, nil
	}
}

func backfillFromEnv(jobs qc.BackfillStore, inv func() *inventory.Inventory, cfg func() ppsd.Config, store backfillSegments, leader func() bool) *backfiller {
	b := &backfiller{jobs: jobs, inv: inv, cfg: cfg, store: store, leader: leader, maxDays: 30, chunk: 6 * time.Hour,
		pause: 500 * time.Millisecond, retries: backfillMaxRetries, now: time.Now}
	if v, err := strconv.Atoi(os.Getenv("QC_BACKFILL_MAX_DAYS")); err == nil && v >= 1 && v <= 400 {
		b.maxDays = v
	}
	if d, err := time.ParseDuration(os.Getenv("QC_BACKFILL_PAUSE")); err == nil && d >= 0 {
		b.pause = d
	}
	if base, tok := os.Getenv("QC_FDSNWS_URL"), os.Getenv("QC_SERVICE_TOKEN_FILE"); base != "" && tok != "" {
		b.fetch = dataselectFetcher(base, tok, &http.Client{Timeout: 5 * time.Minute})
	}
	return b
}

// backfillStatus serves GET /v1/qc/noise/backfill: whether a backfill can run, its cap, and the recent jobs.
func (b *backfiller) status(rw http.ResponseWriter, r *http.Request) {
	jobs, err := b.jobs.Recent(r.Context(), 10)
	if err != nil {
		http.Error(rw, "QC store unavailable", http.StatusServiceUnavailable)
		return
	}
	writeJSON(rw, map[string]any{"enabled": b.fetch != nil, "max_days": b.maxDays, "jobs": jobs})
}

// backfillStart serves POST /v1/qc/noise/backfill {days}.
func (b *backfiller) start(rw http.ResponseWriter, r *http.Request, subject string) {
	if b.fetch == nil {
		http.Error(rw, "no archive configured for the noise backfill", http.StatusServiceUnavailable)
		return
	}
	var body struct {
		Days int `json:"days"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 4096)).Decode(&body); err != nil || body.Days < 1 || body.Days > b.maxDays {
		http.Error(rw, fmt.Sprintf("days must be 1 to %d", b.maxDays), http.StatusBadRequest)
		return
	}
	from, to := backfillWindow(b.now(), body.Days)
	j, err := b.jobs.Create(r.Context(), qc.BackfillJob{Days: body.Days, From: from, To: to, RequestedBy: subject, RequestedAt: b.now().UTC()})
	if errors.Is(err, qc.ErrBackfillActive) {
		http.Error(rw, err.Error(), http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(rw, "QC store unavailable", http.StatusServiceUnavailable)
		return
	}
	slog.Info("noise backfill requested", "job", j.ID, "days", j.Days, "by", subject)
	rw.Header().Set("Content-Type", "application/json")
	rw.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(rw).Encode(j)
}

// backfillCancel serves POST /v1/qc/noise/backfill/{id}/cancel.
func (b *backfiller) cancel(rw http.ResponseWriter, r *http.Request, subject string) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		http.Error(rw, "id must be a number", http.StatusBadRequest)
		return
	}
	ok, err := b.jobs.Cancel(r.Context(), id, b.now().UTC())
	if err != nil {
		http.Error(rw, "QC store unavailable", http.StatusServiceUnavailable)
		return
	}
	if !ok {
		http.Error(rw, "no such active backfill", http.StatusNotFound)
		return
	}
	slog.Info("noise backfill cancelled", "job", id, "by", subject)
	rw.WriteHeader(http.StatusNoContent)
}
