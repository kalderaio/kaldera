package iam

import (
	"context"
	"fmt"
	"strings"
	"time"
)

// AuditQuery selects one page of the audit log, newest first.
type AuditQuery struct {
	Limit  int
	Offset int
	Actor  string     // exact; empty for all
	Via    string     // exact; empty for all
	Action string     // exact; empty for all
	Since  *time.Time // only events at or after this time
}

// AuditPage is one page of the audit log, with the total matching the filters and the actors and actions that
// occur in the whole log (for the console's filter lists).
type AuditPage struct {
	Events  []AuditEvent `json:"events"`
	Total   int          `json:"total"`
	Actors  []string     `json:"actors"`
	Actions []string     `json:"actions"`
}

func (s *Service) AuditPaged(ctx context.Context, q AuditQuery) (AuditPage, error) {
	var where []string
	var args []any
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, fmt.Sprintf(cond, len(args)))
	}
	if q.Actor != "" {
		add("actor = $%d", q.Actor)
	}
	if q.Via != "" {
		add("via = $%d", q.Via)
	}
	if q.Action != "" {
		add("action = $%d", q.Action)
	}
	if q.Since != nil {
		add("at >= $%d", *q.Since)
	}
	clause := ""
	if len(where) > 0 {
		clause = " WHERE " + strings.Join(where, " AND ")
	}
	page := AuditPage{Events: []AuditEvent{}, Actors: []string{}, Actions: []string{}}
	if err := s.db.QueryRow(ctx, "SELECT count(*) FROM audit_events"+clause, args...).Scan(&page.Total); err != nil {
		return page, err
	}
	rows, err := s.db.Query(ctx, fmt.Sprintf("SELECT at, actor, via, action, target, detail FROM audit_events%s ORDER BY id DESC LIMIT $%d OFFSET $%d",
		clause, len(args)+1, len(args)+2), append(args, q.Limit, q.Offset)...)
	if err != nil {
		return page, err
	}
	for rows.Next() {
		var e AuditEvent
		if err := rows.Scan(&e.At, &e.Actor, &e.Via, &e.Action, &e.Target, &e.Detail); err != nil {
			rows.Close()
			return page, err
		}
		page.Events = append(page.Events, e)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return page, err
	}
	for col, dst := range map[string]*[]string{"actor": &page.Actors, "action": &page.Actions} {
		r, err := s.db.Query(ctx, "SELECT DISTINCT "+col+" FROM audit_events ORDER BY 1")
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
