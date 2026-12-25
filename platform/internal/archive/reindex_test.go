package archive

import (
	"context"
	"reflect"
	"testing"
	"time"
)

func TestReindexRebuildsTheIndex(t *testing.T) {
	ctx := context.Background()
	objs := &memObjects{objs: map[string][]byte{}}
	idx := &memIndex{rows: map[Identity]Entry{}}
	s := &S3{Objects: objs, Idx: idx, Prefix: "waveforms/"}
	a, b := "FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST02_00_H_H_Z"
	for _, batch := range [][][]byte{{rec(t, a, 0, 1), rec(t, a, 1, 2), rec(t, b, 0, 3)}, {rec(t, a, 86400, 4)}} {
		if err := s.Add(ctx, batch); err != nil {
			t.Fatal(err)
		}
	}
	want := map[Identity]Entry{}
	for k, e := range idx.rows {
		want[k] = e
	}
	rows := func() map[Identity]Entry {
		out := map[Identity]Entry{}
		for k, e := range idx.rows {
			if e.Stored.IsZero() {
				t.Fatalf("%s has no stored time, so it could replace a newer row", e.Object)
			}
			e.Stored = time.Time{}
			out[k] = e
		}
		return out
	}

	idx.rows = map[Identity]Entry{}
	st, err := s.Reindex(ctx, ReindexOptions{Check: true})
	if err != nil || st.Objects != 3 || st.Records != 4 || len(idx.rows) != 0 {
		t.Fatalf("check writes nothing: %+v %v", st, err)
	}
	if st, err = s.Reindex(ctx, ReindexOptions{}); err != nil || st.Records != 4 || !reflect.DeepEqual(rows(), want) {
		t.Fatalf("%+v %v", st, err)
	}

	idx.rows = map[Identity]Entry{}
	day := t0.UTC().Truncate(24 * time.Hour)
	if st, err = s.Reindex(ctx, ReindexOptions{From: day.Add(24 * time.Hour)}); err != nil || st.Records != 1 {
		t.Fatalf("from the second day: %+v %v", st, err)
	}
	if st, err = s.Reindex(ctx, ReindexOptions{To: day}); err != nil || st.Records != 3 {
		t.Fatalf("to the first day: %+v %v", st, err)
	}

	for k := range objs.objs {
		objs.objs[k] = append(objs.objs[k], "torn"...)
		break
	}
	if st, err = s.Reindex(ctx, ReindexOptions{}); err != nil || len(st.Damaged) != 1 || st.Records != 4 {
		t.Fatalf("a damaged tail is reported and the rest kept: %+v %v", st, err)
	}
}
