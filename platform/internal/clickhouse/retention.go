package clickhouse

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"sort"
	"strconv"
	"strings"
)

// ColdVolume is the storage policy volume that holds parts past their cold age (the object store). A server whose
// policy has no such volume keeps everything on its local disks; the move clauses are left out.
const ColdVolume = "cold"

// Retention is one table's data lifetime: after ColdAfterDays its parts move to the cold volume, after
// DeleteAfterDays its rows are deleted. Zero means never.
type Retention struct {
	Table           string
	TimeExpr        string // a DateTime expression over the table's time column
	ColdAfterDays   int
	DeleteAfterDays int
}

// DefaultRetention is the platform default. Observations, the waveform index and the segment index are records and
// are never deleted; QC minutes, state of health and noise PSDs are derived and kept 400 days. Sites override any of it with
// RetentionFromEnv.
func DefaultRetention() []Retention {
	return []Retention{
		{Table: "observations", TimeExpr: "toDateTime(ts)", ColdAfterDays: 90},
		{Table: "waveform_index", TimeExpr: "toDateTime(start)", ColdAfterDays: 180},
		{Table: "qc_minute", TimeExpr: "minute", ColdAfterDays: 30, DeleteAfterDays: 400},
		{Table: "qc_soh", TimeExpr: "toDateTime(at)", ColdAfterDays: 30, DeleteAfterDays: 400},
		{Table: "qc_psd", TimeExpr: "start", ColdAfterDays: 30, DeleteAfterDays: 400},
		{Table: "segment_index", TimeExpr: "toDateTime(start)", ColdAfterDays: 365},
	}
}

// RetentionFromEnv applies overrides to the defaults. cold and del are comma-separated table=days lists (the values
// of RETENTION_COLD_DAYS and RETENTION_DELETE_DAYS); 0 means never. An unknown table is an error.
func RetentionFromEnv(cold, del string) ([]Retention, error) {
	rs := DefaultRetention()
	byTable := map[string]*Retention{}
	for i := range rs {
		byTable[rs[i].Table] = &rs[i]
	}
	for _, x := range []struct {
		name, val string
		set       func(*Retention, int)
	}{
		{"RETENTION_COLD_DAYS", cold, func(r *Retention, d int) { r.ColdAfterDays = d }},
		{"RETENTION_DELETE_DAYS", del, func(r *Retention, d int) { r.DeleteAfterDays = d }},
	} {
		for _, item := range strings.Split(x.val, ",") {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			table, days, ok := strings.Cut(item, "=")
			r := byTable[strings.TrimSpace(table)]
			n, err := strconv.Atoi(strings.TrimSpace(days))
			if !ok || r == nil || err != nil || n < 0 {
				return nil, fmt.Errorf("clickhouse: %s: %q is not <known table>=<days>", x.name, item)
			}
			x.set(r, n)
		}
	}
	return rs, nil
}

// TTL is the table TTL clause for r; coldOK says whether the table's storage policy has the cold volume. Empty means
// no TTL. Written the way ClickHouse prints it, so it reads the same in SHOW CREATE TABLE.
func (r Retention) TTL(coldOK bool) string {
	var parts []string
	if coldOK && r.ColdAfterDays > 0 && (r.DeleteAfterDays == 0 || r.ColdAfterDays < r.DeleteAfterDays) {
		parts = append(parts, fmt.Sprintf("%s + toIntervalDay(%d) TO VOLUME '%s'", r.TimeExpr, r.ColdAfterDays, ColdVolume))
	}
	if r.DeleteAfterDays > 0 {
		parts = append(parts, fmt.Sprintf("%s + toIntervalDay(%d)", r.TimeExpr, r.DeleteAfterDays))
	}
	return strings.Join(parts, ", ")
}

// Execer is the part of the client ApplyRetention needs.
type Execer interface {
	Exec(ctx context.Context, sql string) error
	Query(ctx context.Context, sql string, params map[string]string) ([]byte, error)
}

// ApplyRetention brings each table's TTL to its policy. A TTL is changed only when it differs from the one this
// function last applied (table retention_applied), because a changed TTL is recalculated over every existing part,
// which costs a rewrite. Run it from one process at a time, after the migrations.
func ApplyRetention(ctx context.Context, db Execer, rs []Retention) (changed []string, err error) {
	sort.Slice(rs, func(i, j int) bool { return rs[i].Table < rs[j].Table })
	for _, r := range rs {
		if !identOK(r.Table) {
			return changed, fmt.Errorf("clickhouse: invalid table name %q", r.Table)
		}
		info, err := queryRow(ctx, db, `SELECT storage_policy, toString(position(create_table_query, ' TTL ') > 0) AS has_ttl
FROM system.tables WHERE database = currentDatabase() AND name = {t:String}`, map[string]string{"t": r.Table})
		if err != nil {
			return changed, err
		}
		if _, ok := info["storage_policy"]; !ok {
			return changed, fmt.Errorf("clickhouse: table %s does not exist; run the migrations first", r.Table)
		}
		vol, err := queryRow(ctx, db, `SELECT toString(count()) AS n FROM system.storage_policies
WHERE policy_name = {p:String} AND volume_name = {v:String}`, map[string]string{"p": info["storage_policy"], "v": ColdVolume})
		if err != nil {
			return changed, err
		}
		coldOK := vol["n"] != "" && vol["n"] != "0"
		if r.ColdAfterDays > 0 && !coldOK {
			slog.Warn("retention: the storage policy has no cold volume; parts stay on local disk", "table", r.Table,
				"policy", info["storage_policy"], "volume", ColdVolume)
		}
		want := r.TTL(coldOK)
		last, err := queryRow(ctx, db, `SELECT ttl FROM retention_applied FINAL WHERE table_name = {t:String}`,
			map[string]string{"t": r.Table})
		if err != nil {
			return changed, err
		}
		if prev, ok := last["ttl"]; ok && prev == want {
			continue
		}
		switch {
		case want != "":
			err = db.Exec(ctx, "ALTER TABLE "+r.Table+" MODIFY TTL "+want)
		case info["has_ttl"] == "1":
			err = db.Exec(ctx, "ALTER TABLE "+r.Table+" REMOVE TTL")
		}
		if err != nil {
			return changed, fmt.Errorf("clickhouse: retention of %s: %w", r.Table, err)
		}
		row, _ := json.Marshal(map[string]string{"table_name": r.Table, "ttl": want})
		if err := db.Exec(ctx, "INSERT INTO retention_applied (table_name, ttl) FORMAT JSONEachRow "+string(row)); err != nil {
			return changed, fmt.Errorf("clickhouse: record retention of %s: %w", r.Table, err)
		}
		slog.Info("retention: applied", "table", r.Table, "ttl", want)
		changed = append(changed, r.Table)
	}
	return changed, nil
}

func queryRow(ctx context.Context, db Execer, sql string, p map[string]string) (map[string]string, error) {
	out, err := db.Query(ctx, sql, p)
	if err != nil {
		return nil, err
	}
	row := map[string]string{}
	line, _, _ := bytes.Cut(bytes.TrimSpace(out), []byte("\n"))
	if len(line) == 0 {
		return row, nil
	}
	if err := json.Unmarshal(line, &row); err != nil {
		return nil, fmt.Errorf("clickhouse: %w", err)
	}
	return row, nil
}

func identOK(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		if !(c == '_' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9') {
			return false
		}
	}
	return true
}
