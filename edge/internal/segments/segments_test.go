package segments

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRINEXSpan(t *testing.T) {
	for name, want := range map[string]struct {
		start  time.Time
		period time.Duration
	}{
		"ST0100IDN_R_20263320100_01H_30S_MO.rnx":    {time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC), time.Hour},
		"ST0100IDN_R_20263320000_01D_30S_MO.crx.gz": {time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC), 24 * time.Hour},
		"/data/gnss/st01332b.26o":                   {time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC), time.Hour},
		"st013320.26o.gz":                           {time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC), 24 * time.Hour},
	} {
		start, period, ok := RINEXSpan(name)
		if !ok || !start.Equal(want.start) || period != want.period {
			t.Errorf("%s: %v %v %v", name, start, period, ok)
		}
	}
	for _, bad := range []string{"notes.txt", "ST0100IDN_R_20263992500_01H_30S_MO.rnx"} {
		if _, _, ok := RINEXSpan(bad); ok {
			t.Errorf("%s accepted", bad)
		}
	}
}

const header = `     3.04           OBSERVATION DATA    M                   RINEX VERSION / TYPE
  2026    11    28     1     0    0.0000000     GPS         TIME OF FIRST OBS
  2026    11    28     1    59   30.0000000     GPS         TIME OF LAST OBS
                                                            END OF HEADER
`

func TestRINEXFirstObs(t *testing.T) {
	first, last, ok := RINEXFirstObs(strings.NewReader(header))
	if !ok || !first.Equal(time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC)) || !last.Equal(time.Date(2026, 11, 28, 1, 59, 30, 0, time.UTC)) {
		t.Fatalf("%v %v %v", first, last, ok)
	}
}

type upload struct {
	sid        string
	start, end time.Time
	body       string
}

func TestCollector(t *testing.T) {
	dir := t.TempDir()
	write := func(name, body string, age time.Duration) {
		p := filepath.Join(dir, name)
		os.WriteFile(p, []byte(body), 0o640)
		mt := time.Now().Add(-age)
		os.Chtimes(p, mt, mt)
	}
	write("ST0100IDN_R_20263320100_01H_30S_MO.rnx", "hour 01", 10*time.Minute)
	write("ST0100IDN_R_20263320200_01H_30S_MO.rnx", "hour 02 still being written", 10*time.Second)
	write("odd-name.rnx", header, 10*time.Minute) // time range from the header
	write("garbage.rnx", "no times at all", 10*time.Minute)

	c := &Collector{SID: "FDSN:XX_ST01_GN_R_N_X", Dir: dir, StateFile: filepath.Join(t.TempDir(), "state.json")}
	var got []upload
	fail := false
	up := func(_ context.Context, sid string, start, end time.Time, sha, _ string, body io.Reader, size int64) error {
		if fail {
			return errors.New("link down")
		}
		b, _ := io.ReadAll(body)
		if int64(len(b)) != size || len(sha) != 64 {
			t.Fatalf("size %d/%d sha %q", len(b), size, sha)
		}
		got = append(got, upload{sid, start, end, string(b)})
		return nil
	}
	ctx := context.Background()
	n, err := c.Scan(ctx, up, time.Now())
	if err != nil || n != 2 {
		t.Fatalf("first scan: %d %v %+v", n, err, got)
	}
	if !got[0].start.Equal(time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC)) || got[0].end.Sub(got[0].start) != time.Hour {
		t.Fatalf("named file span: %+v", got[0])
	}
	if !got[1].end.Equal(time.Date(2026, 11, 28, 1, 59, 30, 0, time.UTC)) {
		t.Fatalf("header span: %+v", got[1])
	}
	// Nothing new: nothing sent. The growing file completes; a failed upload is retried on the next scan.
	if n, _ := c.Scan(ctx, up, time.Now()); n != 0 {
		t.Fatalf("rescan sent %d", n)
	}
	write("ST0100IDN_R_20263320200_01H_30S_MO.rnx", "hour 02 complete", 5*time.Minute)
	fail = true
	if _, err := c.Scan(ctx, up, time.Now()); err == nil {
		t.Fatal("failed upload not reported")
	}
	fail = false
	if n, err := c.Scan(ctx, up, time.Now()); n != 1 || err != nil || got[2].body != "hour 02 complete" {
		t.Fatalf("retry: %d %v %+v", n, err, got)
	}
	// A file rewritten with new content is sent again.
	write("ST0100IDN_R_20263320100_01H_30S_MO.rnx", "hour 01 corrected", 5*time.Minute)
	if n, _ := c.Scan(ctx, up, time.Now()); n != 1 {
		t.Fatalf("changed file sent %d times", n)
	}
}
