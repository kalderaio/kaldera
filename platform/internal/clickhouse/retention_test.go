package clickhouse

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// fakeCH answers the retention queries from maps and records every statement.
type fakeCH struct {
	policy  map[string]string // table -> storage policy
	hasTTL  map[string]bool
	volumes map[string]bool // policy -> has the cold volume
	applied map[string]string
	execs   []string
}

func (f *fakeCH) Query(_ context.Context, sql string, p map[string]string) ([]byte, error) {
	var row map[string]string
	switch {
	case strings.Contains(sql, "FROM system.tables"):
		pol, ok := f.policy[p["t"]]
		if !ok {
			return nil, nil
		}
		ttl := "0"
		if f.hasTTL[p["t"]] {
			ttl = "1"
		}
		row = map[string]string{"storage_policy": pol, "has_ttl": ttl}
	case strings.Contains(sql, "FROM system.storage_policies"):
		n := "0"
		if f.volumes[p["p"]] && p["v"] == ColdVolume {
			n = "1"
		}
		row = map[string]string{"n": n}
	case strings.Contains(sql, "FROM retention_applied"):
		ttl, ok := f.applied[p["t"]]
		if !ok {
			return nil, nil
		}
		row = map[string]string{"ttl": ttl}
	}
	return json.Marshal(row)
}

func (f *fakeCH) Exec(_ context.Context, sql string) error {
	f.execs = append(f.execs, sql)
	if strings.HasPrefix(sql, "INSERT INTO retention_applied") {
		var r struct {
			Table string `json:"table_name"`
			TTL   string `json:"ttl"`
		}
		if err := json.Unmarshal([]byte(sql[strings.Index(sql, "{"):]), &r); err != nil {
			return err
		}
		f.applied[r.Table] = r.TTL
	}
	if strings.Contains(sql, " MODIFY TTL ") {
		f.hasTTL[strings.Fields(sql)[2]] = true
	}
	return nil
}

func newFake(cold bool) *fakeCH {
	f := &fakeCH{policy: map[string]string{}, hasTTL: map[string]bool{"qc_minute": true, "qc_soh": true, "qc_psd": true},
		volumes: map[string]bool{"default": cold}, applied: map[string]string{}}
	for _, r := range DefaultRetention() {
		f.policy[r.Table] = "default"
	}
	return f
}

func TestRetentionTTL(t *testing.T) {
	r := Retention{Table: "qc_minute", TimeExpr: "minute", ColdAfterDays: 30, DeleteAfterDays: 400}
	if got := r.TTL(true); got != "minute + toIntervalDay(30) TO VOLUME 'cold', minute + toIntervalDay(400)" {
		t.Fatal(got)
	}
	if got := r.TTL(false); got != "minute + toIntervalDay(400)" {
		t.Fatal(got)
	}
	r.ColdAfterDays = 500 // after the rows are gone: pointless
	if got := r.TTL(true); got != "minute + toIntervalDay(400)" {
		t.Fatal(got)
	}
	if got := (Retention{Table: "x", TimeExpr: "t"}).TTL(true); got != "" {
		t.Fatal(got)
	}
}

func TestRetentionFromEnv(t *testing.T) {
	rs, err := RetentionFromEnv("observations=30, waveform_index=0", "qc_minute=90")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]Retention{}
	for _, r := range rs {
		got[r.Table] = r
	}
	if got["observations"].ColdAfterDays != 30 || got["waveform_index"].ColdAfterDays != 0 ||
		got["qc_minute"].DeleteAfterDays != 90 || got["qc_soh"].DeleteAfterDays != 400 {
		t.Fatalf("%+v", got)
	}
	for _, bad := range []string{"nosuch=3", "observations", "observations=-1", "observations=x"} {
		if _, err := RetentionFromEnv(bad, ""); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestApplyRetention(t *testing.T) {
	ctx := context.Background()
	f := newFake(true)
	changed, err := ApplyRetention(ctx, f, DefaultRetention())
	if err != nil {
		t.Fatal(err)
	}
	if len(changed) != 6 {
		t.Fatalf("first run changed %v", changed)
	}
	if !contains(f.execs, "ALTER TABLE qc_minute MODIFY TTL minute + toIntervalDay(30) TO VOLUME 'cold', minute + toIntervalDay(400)") {
		t.Fatalf("statements %v", f.execs)
	}

	// Nothing changed: nothing is altered, so no part is rewritten.
	f.execs = nil
	if changed, err = ApplyRetention(ctx, f, DefaultRetention()); err != nil || len(changed) != 0 || len(f.execs) != 0 {
		t.Fatalf("second run changed %v, ran %v, %v", changed, f.execs, err)
	}

	// A site keeps QC minutes forever and on local disk: the TTL is removed.
	rs, _ := RetentionFromEnv("qc_minute=0", "qc_minute=0")
	f.execs = nil
	if changed, err = ApplyRetention(ctx, f, rs); err != nil || len(changed) != 1 ||
		!contains(f.execs, "ALTER TABLE qc_minute REMOVE TTL") {
		t.Fatalf("changed %v, ran %v, %v", changed, f.execs, err)
	}
}

func TestApplyRetentionWithoutColdVolume(t *testing.T) {
	f := newFake(false)
	if _, err := ApplyRetention(context.Background(), f, DefaultRetention()); err != nil {
		t.Fatal(err)
	}
	for _, s := range f.execs {
		if strings.Contains(s, "VOLUME") {
			t.Fatalf("move clause without a cold volume: %s", s)
		}
	}
	if f.applied["observations"] != "" || f.applied["qc_soh"] != "toDateTime(at) + toIntervalDay(400)" {
		t.Fatalf("applied %v", f.applied)
	}
	// The cold volume is configured later: the next run adds the move clauses.
	f.volumes["default"] = true
	changed, err := ApplyRetention(context.Background(), f, DefaultRetention())
	if err != nil || len(changed) != 6 {
		t.Fatalf("changed %v, %v", changed, err)
	}
}

func TestApplyRetentionMissingTable(t *testing.T) {
	f := newFake(true)
	delete(f.policy, "qc_soh")
	if _, err := ApplyRetention(context.Background(), f, DefaultRetention()); err == nil || !strings.Contains(err.Error(), "qc_soh") {
		t.Fatalf("err %v", err)
	}
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}
