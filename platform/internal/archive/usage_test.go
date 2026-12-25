package archive

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestSDSUsage(t *testing.T) {
	root := t.TempDir()
	write := func(rel string, n int) {
		p := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, make([]byte, n), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("2026/YY/STN01/HHZ.D/YY.STN01.00.HHZ.D.2026.332", 300)
	write("2026/YY/STN01/HHN.D/YY.STN01.00.HHN.D.2026.332", 200)
	write("2026/XX/ST01/HHZ.D/XX.ST01..HHZ.D.2026.001", 50)
	write("2026/XX/notes.txt", 999) // not a day file

	s := &SDS{root: root}
	u, err := s.Usage(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if u.Bytes != 550 || u.Files != 3 || u.Backend != "sds" {
		t.Errorf("usage %+v", u)
	}
	if u.ByNetwork["YY"] != 500 || u.ByNetwork["XX"] != 50 {
		t.Errorf("by network %v", u.ByNetwork)
	}
	if u.ByDay["2026-11-28"] != 500 || u.ByDay["2026-01-01"] != 50 {
		t.Errorf("by day %v", u.ByDay)
	}
	if u.Disk == nil || u.Disk.Total <= 0 || u.Disk.Free > u.Disk.Total {
		t.Errorf("disk %+v", u.Disk)
	}
}
