package seedlink

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/shared/mseed3"
)

func recAt(t *testing.T, sid string, start time.Time, first int32) []byte {
	t.Helper()
	s := make([]int32, 100)
	for i := range s {
		s[i] = first + int32(i)
	}
	b, err := mseed3.Encode(&mseed3.Record{SID: sid, Start: start, SampleRate: 100, Samples: s})
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// liveRevoked ends the access of token "st01" while a test runs.
var liveRevoked atomic.Bool

// liveAuth: token "all" reads everything, "st01" reads ST01's HHZ only, anything else is unauthenticated.
func liveAuth(w http.ResponseWriter, r *http.Request) (func(string) bool, bool) {
	switch r.Header.Get("Authorization") {
	case "Bearer all":
		return func(string) bool { return true }, true
	case "Bearer st01":
		return func(sid string) bool { return sid == "FDSN:XX_ST01_00_H_H_Z" && !liveRevoked.Load() }, true
	}
	http.Error(w, "unauthorized", http.StatusUnauthorized)
	return nil, false
}

func liveGet(t *testing.T, ctx context.Context, base, token string, q url.Values) *http.Response {
	t.Helper()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, base+"/v1/live?"+q.Encode(), nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	return resp
}

func TestLiveRequests(t *testing.T) {
	srv := httptest.NewServer(LiveHandler(NewRing(1000), liveAuth))
	defer srv.Close()
	a, b := "FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z"
	many := url.Values{}
	for range LiveMaxStreams + 1 {
		many.Add("sid", a)
	}
	for _, c := range []struct {
		name, token string
		q           url.Values
		want        int
	}{
		{"no token", "", url.Values{"sid": {a}}, 401},
		{"stream not readable", "st01", url.Values{"sid": {a, b}}, 403},
		{"bad sid", "all", url.Values{"sid": {"XX.ST01"}}, 400},
		{"no sid", "all", url.Values{}, 400},
		{"too many", "all", many, 400},
		{"backfill too long", "all", url.Values{"sid": {a}, "backfill": {"601"}}, 400},
	} {
		resp := liveGet(t, context.Background(), srv.URL, c.token, c.q)
		resp.Body.Close()
		if resp.StatusCode != c.want {
			t.Errorf("%s: %d, want %d", c.name, resp.StatusCode, c.want)
		}
	}
}

func TestLiveStream(t *testing.T) {
	ring := NewRing(1000)
	srv := httptest.NewServer(LiveHandler(ring, liveAuth))
	defer srv.Close()
	a, b := "FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z"
	now := time.Now().UTC().Truncate(time.Second)
	old := now.Add(-5 * time.Minute)
	if _, err := ring.AddRecord(recAt(t, a, old, 0)); err != nil { // before the backfill window
		t.Fatal(err)
	}
	for i, start := range []time.Time{now.Add(-30 * time.Second), now.Add(-20 * time.Second)} {
		ring.AddRecord(recAt(t, a, start, int32(1000*(i+1))))
		ring.AddRecord(recAt(t, b, start, -1))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	resp := liveGet(t, ctx, srv.URL, "st01", url.Values{"sid": {a}, "backfill": {"60"}})
	defer resp.Body.Close()
	if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatalf("%d %s", resp.StatusCode, resp.Header.Get("Content-Type"))
	}
	events := make(chan LiveRecord)
	go func() {
		sc := bufio.NewScanner(resp.Body)
		sc.Buffer(nil, 1<<20)
		event := ""
		for sc.Scan() {
			line := sc.Text()
			switch {
			case strings.HasPrefix(line, "event: "):
				event = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: ") && event == "record":
				var r LiveRecord
				if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &r); err != nil {
					t.Error(err)
				}
				events <- r
			}
		}
		close(events)
	}()
	next := func() LiveRecord {
		t.Helper()
		select {
		case r, ok := <-events:
			if !ok {
				t.Fatal("stream ended")
			}
			return r
		case <-ctx.Done():
			t.Fatal("no event")
		}
		return LiveRecord{}
	}

	// Backfill: the two recent records of the selected stream, in order, nothing from the other stream.
	for i, want := range []int32{1000, 2000} {
		r := next()
		if r.SID != a || r.Samples[0] != want || len(r.Samples) != 100 || r.SampleRate != 100 {
			t.Fatalf("backfill %d: %+v", i, r)
		}
	}
	// Then new records as they arrive.
	ring.AddRecord(recAt(t, b, now.Add(-10*time.Second), -1))
	ring.AddRecord(recAt(t, a, now.Add(-10*time.Second), 3000))
	if r := next(); r.Samples[0] != 3000 || !r.Start.Equal(now.Add(-10*time.Second)) {
		t.Fatalf("live: %+v", r)
	}
	// Access revoked: the feed ends at the next record.
	liveRevoked.Store(true)
	defer liveRevoked.Store(false)
	ring.AddRecord(recAt(t, a, now, 4000))
	select {
	case r, ok := <-events:
		if ok {
			t.Fatalf("a record after the access ended: %+v", r)
		}
	case <-ctx.Done():
		t.Fatal("the feed did not end")
	}
}

func TestRingNextWait(t *testing.T) {
	ring := NewRing(1000)
	_, pos := ring.Bounds()
	start := time.Now()
	if _, _, _, got, open := ring.NextWait(pos, nil, 50*time.Millisecond); got || !open {
		t.Fatalf("got=%v open=%v, want a timeout", got, open)
	}
	if time.Since(start) < 50*time.Millisecond {
		t.Fatal("returned early")
	}
	done := make(chan struct{})
	close(done)
	if _, _, _, _, open := ring.NextWait(pos, done, time.Minute); open {
		t.Fatal("done did not end the wait")
	}
}
