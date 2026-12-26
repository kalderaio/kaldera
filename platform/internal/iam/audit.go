package iam

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// AuditQuery selects one page of the audit log, newest first.
type AuditQuery struct {
	Limit   int
	Offset  int
	Service string     // exact; empty for all
	Actor   string     // exact; empty for all
	Via     string     // exact; empty for all
	Action  string     // exact, or a group as "session.*"; empty for all
	Since   *time.Time // only events at or after this time
}

// AuditPage is one page of the audit log, with the total matching the filters and the actors and actions that
// occur in the whole log, or in the chosen service's part of it (for the console's filter lists).
type AuditPage struct {
	Events   []AuditEvent `json:"events"`
	Total    int          `json:"total"`
	Services []string     `json:"services"`
	Actors   []string     `json:"actors"`
	Actions  []string     `json:"actions"`
}

func (s *Service) AuditPaged(ctx context.Context, q AuditQuery) (AuditPage, error) {
	var where []string
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, fmt.Sprintf(cond, len(args)))
	}
	if q.Service != "" {
		add("service = $%d", q.Service)
	}
	if q.Actor != "" {
		add("actor = $%d", q.Actor)
	}
	if q.Via != "" {
		add("via = $%d", q.Via)
	}
	if group, ok := strings.CutSuffix(q.Action, ".*"); ok {
		add("starts_with(action, $%d)", group+".")
	} else if q.Action != "" {
		add("action = $%d", q.Action)
	}
	if q.Since != nil {
		add("at >= $%d", *q.Since)
	}
	clause := ""
	if len(where) > 0 {
		clause = " WHERE " + strings.Join(where, " AND ")
	}
	page := AuditPage{Events: []AuditEvent{}, Services: []string{}, Actors: []string{}, Actions: []string{}}
	if err := s.db.QueryRow(ctx, "SELECT count(*) FROM audit_events"+clause, args...).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := s.db.Query(ctx, fmt.Sprintf("SELECT at, service, actor, via, action, target, detail FROM audit_events%s ORDER BY at DESC, id DESC LIMIT $%d OFFSET $%d",
		clause, len(args)+1, len(args)+2), append(args, q.Limit, q.Offset)...)
	if err != nil {
		return page, err
	}
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.At, &e.Service, &e.Actor, &e.Via, &e.Action, &e.Target, &e.Detail); err != nil {
			rows.Close()
			return page, err
		}
		page.Events = append(page.Events, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return page, err
	}
	for col, dst := range map[string]*[]string{"service": &page.Services, "actor": &page.Actors, "action": &page.Actions} {
		// Walks the column's index from one value to the next instead of reading the whole log.
		sql, args := strings.ReplaceAll(`WITH RECURSIVE t AS (
			(SELECT col FROM audit_events ORDER BY col LIMIT 1)
			UNION ALL SELECT (SELECT a.col FROM audit_events a WHERE a.col > t.col ORDER BY a.col LIMIT 1) FROM t WHERE t.col IS NOT NULL
		) SELECT col FROM t WHERE col IS NOT NULL`, "col", col), []any{}
		if q.Service != "" && col != "service" {
			sql, args = "SELECT DISTINCT "+col+" FROM audit_events WHERE service = $1 ORDER BY 1", []any{q.Service}
		}
		r, err := s.db.Query(ctx, sql, args...)
		if err != nil {
			return page, err
		}
		for r.Next() {
			var v string
			if err := r.Scan(&v); err != nil {
				r.Close()
				return page, err
			}
			*dst = append(*dst, v)
		}
		r.Close()
	}
	return page, nil
}

//go:embed audit_actions.json
var auditActionsJSON []byte

// auditActions are IAM's own actions; auditVia refuses any other, so that the console can name each.
var auditActions = func() map[string]bool {
	var names []string
	if err := json.Unmarshal(auditActionsJSON, &names); err != nil {
		panic("iam: audit_actions.json: " + err.Error())
	}
	out := map[string]bool{}
	for _, n := range names {
		out[n] = true
	}
	return out
}()

var (
	auditID      = regexp.MustCompile(`^[0-9a-f]{32}$`)
	auditService = regexp.MustCompile(`^[a-z][a-z0-9-]{0,39}$`)
	auditActor   = regexp.MustCompile(`^(user|service):.{1,254}$`)
)

// appendAudit takes other services' entries from service:audit-writer. An entry sent twice is kept once.
func (s *Service) appendAudit(w http.ResponseWriter, r *http.Request) {
	c, ok := s.caller(w, r)
	if !ok {
		return
	}
	if auth.PrincipalOf(c.Kind, c.Subject) != audittrail.Writer {
		writeError(w, http.StatusForbidden, "only "+audittrail.Writer+" adds to the audit trail")
		return
	}
	var in struct {
		Entries []audittrail.Entry `json:"entries"`
	}
	if !decodeLimit(w, r, &in, 4<<20) {
		return
	}
	if len(in.Entries) == 0 || len(in.Entries) > audittrail.MaxBatch {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("send 1 to %d entries", audittrail.MaxBatch))
		return
	}
	latest := s.now().Add(5 * time.Minute)
	for i, e := range in.Entries {
		if !auditID.MatchString(e.ID) || !auditService.MatchString(e.Service) || e.Service == "iam" || !auditActor.MatchString(e.Actor) ||
			!audittrail.ActionName.MatchString(e.Action) || e.At.IsZero() || e.At.After(latest) {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("entry %d needs an id, a past time, a service other than iam, an actor and an action such as catalogue.archive", i+1))
			return
		}
	}
	tx, err := s.db.Begin(r.Context())
	if err == nil {
		defer tx.Rollback(r.Context())
		for _, e := range in.Entries {
			if _, err = tx.Exec(r.Context(), `INSERT INTO audit_events (entry_id, at, service, actor, via, action, target, detail)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (entry_id) WHERE entry_id IS NOT NULL DO NOTHING`,
				e.ID, e.At, e.Service, principalName(e.Actor), auditName(e.Via), e.Action, clip(e.Target, 500), clip(e.Detail, 1000)); err != nil {
				break
			}
		}
	}
	if err == nil {
		err = tx.Commit(r.Context())
	}
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "could not keep the entries")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func auditName(via string) string {
	if via == "" {
		return ""
	}
	return principalName(via)
}

func clip(s string, n int) string {
	s = strings.ToValidUTF8(strings.ReplaceAll(s, "\x00", ""), "")
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}
