package iam

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

// Groups: IAM's table holds each group's id, display name and description; who is a member, until when, and what
// the group is granted are relationships in the authorization model, written inside the same request.

const MaxGroupMembers = 500

var groupIDRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,40}$`)

var ErrGroupExists = errors.New("a group with this id already exists")

var ErrExpired = errors.New("this account has expired")

var ErrInactive = errors.New("the account is disabled, expired or removed")

// invalid is a rule the caller broke; HTTP answers it with 400.
type invalid string

func (e invalid) Error() string { return string(e) }

type Group struct {
	Name        string    `json:"name"`
	ID          string    `json:"id"`
	DisplayName string    `json:"display_name"`
	Description string    `json:"description"`
	Members     []Member  `json:"members"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
}

type Member struct {
	User      string     `json:"user"`
	ExpiresAt *time.Time `json:"expires_at"`
}

func groupName(id string) string   { return resname.MustBuild("group", id) }
func groupObject(id string) string { return "group:" + id }

func normaliseGroup(g *Group) error {
	if !groupIDRe.MatchString(g.ID) {
		return invalid("a group id is 2 to 41 characters of a-z, 0-9 and dash, starting with a letter or digit")
	}
	g.DisplayName = strings.TrimSpace(g.DisplayName)
	g.Description = strings.TrimSpace(g.Description)
	if g.DisplayName == "" || len(g.DisplayName) > 100 {
		return invalid("a group's display name is 1 to 100 characters")
	}
	if len(g.Description) > 500 {
		return invalid("a description is at most 500 characters")
	}
	return nil
}

func (s *Service) ListGroups(ctx context.Context) ([]Group, error) {
	return s.queryGroups(ctx, "", nil)
}

func (s *Service) GetGroup(ctx context.Context, id string) (Group, error) {
	gs, err := s.queryGroups(ctx, "WHERE id = $1", []any{id})
	if err != nil {
		return Group{}, err
	}
	if len(gs) == 0 {
		return Group{}, ErrNotFound
	}
	return gs[0], nil
}

func (s *Service) queryGroups(ctx context.Context, where string, args []any) ([]Group, error) {
	rows, err := s.db.Query(ctx, `SELECT id, name, description, created_at, updated_at FROM groups `+where+` ORDER BY id`, args...)
	if err != nil {
		return nil, err
	}
	out := []Group{}
	for rows.Next() {
		g := Group{Members: []Member{}}
		if err := rows.Scan(&g.ID, &g.DisplayName, &g.Description, &g.CreatedAt, &g.UpdatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		g.Name = groupName(g.ID)
		out = append(out, g)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range out {
		ms, err := s.members(ctx, out[i].ID)
		if err != nil {
			return nil, err
		}
		for _, e := range sortedKeys(ms) {
			out[i].Members = append(out[i].Members, Member{User: e, ExpiresAt: ms[e]})
		}
	}
	return out, nil
}

// members reads a group's members and their expiry from the authorization model, expired ones included.
func (s *Service) members(ctx context.Context, id string) (map[string]*time.Time, error) {
	ts, err := s.authz.Backend().Read(ctx, authz.Filter{Object: groupObject(id), Relation: "member"})
	if err != nil {
		return nil, err
	}
	out := map[string]*time.Time{}
	for _, t := range ts {
		if e, ok := strings.CutPrefix(t.User, "user:"); ok {
			out[e] = t.ValidUntil
		}
	}
	return out, nil
}

// CreateGroup adds a group, with its members when g.Members is not nil.
func (s *Service) CreateGroup(ctx context.Context, actor string, g Group) (Group, error) {
	if err := normaliseGroup(&g); err != nil {
		return Group{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Group{}, err
	}
	defer tx.Rollback(ctx)
	_, err = tx.Exec(ctx, `INSERT INTO groups (id, name, description) VALUES ($1, $2, $3)`, g.ID, g.DisplayName, g.Description)
	if err != nil {
		var pe *pgconn.PgError
		if errors.As(err, &pe) && pe.Code == "23505" {
			return Group{}, ErrGroupExists
		}
		return Group{}, err
	}
	if err := s.audit(ctx, tx, actor, "group.create", groupName(g.ID), g.DisplayName); err != nil {
		return Group{}, err
	}
	writes := []authz.Tuple{{User: authz.Platform, Relation: "parent", Object: groupObject(g.ID)}}
	if err := s.authz.Write(ctx, writes, nil); err != nil {
		return Group{}, err
	}
	if g.Members != nil {
		if err := s.setMembers(ctx, tx, actor, g.ID, g.Members); err != nil {
			return Group{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Group{}, err
	}
	return s.GetGroup(ctx, g.ID)
}

// UpdateGroup changes a group's display name and description, and its members when g.Members is not nil.
func (s *Service) UpdateGroup(ctx context.Context, actor, id string, g Group) (Group, error) {
	g.ID = id
	if err := normaliseGroup(&g); err != nil {
		return Group{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Group{}, err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE groups SET name = $2, description = $3, updated_at = now() WHERE id = $1`, g.ID, g.DisplayName, g.Description)
	if err != nil {
		return Group{}, err
	}
	if tag.RowsAffected() == 0 {
		return Group{}, ErrNotFound
	}
	if err := s.audit(ctx, tx, actor, "group.update", groupName(g.ID), g.DisplayName); err != nil {
		return Group{}, err
	}
	if g.Members != nil {
		if err := s.setMembers(ctx, tx, actor, g.ID, g.Members); err != nil {
			return Group{}, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Group{}, err
	}
	return s.GetGroup(ctx, g.ID)
}

// DeleteGroup removes the group, its memberships and every grant to it.
func (s *Service) DeleteGroup(ctx context.Context, actor, id string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `DELETE FROM groups WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	be := s.authz.Backend()
	own, err := be.Read(ctx, authz.Filter{Object: groupObject(id)})
	if err != nil {
		return err
	}
	var grants []authz.Tuple
	for _, typ := range s.authz.Model().Types() {
		if len(s.authz.Model().Grantable(typ)) == 0 {
			continue
		}
		ts, err := be.Read(ctx, authz.Filter{User: groupObject(id) + "#member", Object: typ + ":"})
		if err != nil {
			return err
		}
		grants = append(grants, ts...)
	}
	if err := s.audit(ctx, tx, actor, "group.delete", groupName(id), fmt.Sprintf("members=%d grants=%d", countRel(own, "member"), len(grants))); err != nil {
		return err
	}
	if err := s.deleteTuples(ctx, append(grants, own...)); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func countRel(ts []authz.Tuple, rel string) int {
	n := 0
	for _, t := range ts {
		if t.Relation == rel {
			n++
		}
	}
	return n
}

func (s *Service) deleteTuples(ctx context.Context, ts []authz.Tuple) error {
	for len(ts) > 0 {
		n := min(len(ts), 100)
		if err := s.authz.Write(ctx, nil, ts[:n]); err != nil {
			return err
		}
		ts = ts[n:]
	}
	return nil
}

func (s *Service) SetMembers(ctx context.Context, actor, id string, members []Member) (Group, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Group{}, err
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE groups SET updated_at = now() WHERE id = $1`, id); err != nil {
		return Group{}, err
	}
	if err := s.setMembers(ctx, tx, actor, id, members); err != nil {
		return Group{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return Group{}, err
	}
	return s.GetGroup(ctx, id)
}

// setMembers replaces the members and audits the difference. A new or changed expiry must be in the future; an
// existing member's unchanged expiry may have passed, so a list read back can be saved again.
func (s *Service) setMembers(ctx context.Context, tx dbtx, actor, id string, members []Member) error {
	if len(members) > MaxGroupMembers {
		return invalid(fmt.Sprintf("a group has at most %d members", MaxGroupMembers))
	}
	var locked string
	if err := tx.QueryRow(ctx, `SELECT id FROM groups WHERE id = $1 FOR UPDATE`, id).Scan(&locked); err != nil {
		if isNoRows(err) {
			return ErrNotFound
		}
		return err
	}
	old, err := s.members(ctx, id)
	if err != nil {
		return err
	}
	now := s.now()
	next := map[string]*time.Time{}
	emails := make([]string, 0, len(members))
	for _, m := range members {
		e, err := NormaliseEmail(m.User)
		if err != nil {
			return invalid(fmt.Sprintf("member %q: %v", m.User, err))
		}
		if _, dup := next[e]; dup {
			return invalid("member listed twice: " + e)
		}
		var exp *time.Time
		if m.ExpiresAt != nil {
			v := m.ExpiresAt.UTC().Truncate(time.Second)
			exp = &v
			prev, was := old[e]
			unchanged := was && prev != nil && prev.Equal(v)
			if !unchanged && !v.After(now) {
				return invalid("membership expiry for " + e + " must be in the future")
			}
		}
		next[e] = exp
		emails = append(emails, e)
	}
	known := map[string]bool{}
	rows, err := tx.Query(ctx, `SELECT email FROM users WHERE email = ANY($1)`, emails)
	if err != nil {
		return err
	}
	for rows.Next() {
		var e string
		if err := rows.Scan(&e); err != nil {
			rows.Close()
			return err
		}
		known[e] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, e := range emails {
		if !known[e] {
			return invalid("no such user " + e)
		}
	}
	d := membersDiff(old, next)
	if d == "" {
		return nil
	}
	if err := s.audit(ctx, tx, actor, "group.members", groupName(id), d); err != nil {
		return err
	}
	var writes, deletes []authz.Tuple
	for e, t := range next {
		if prev, was := old[e]; !was || !sameTime(prev, t) {
			writes = append(writes, authz.Tuple{User: "user:" + e, Relation: "member", Object: groupObject(id), ValidUntil: t})
		}
	}
	for e := range old {
		if _, ok := next[e]; !ok {
			deletes = append(deletes, authz.Tuple{User: "user:" + e, Relation: "member", Object: groupObject(id)})
		}
	}
	for len(writes)+len(deletes) > 0 {
		nd := min(len(deletes), 100)
		nw := min(len(writes), 100-nd)
		if err := s.authz.Write(ctx, writes[:nw], deletes[:nd]); err != nil {
			return err
		}
		writes, deletes = writes[nw:], deletes[nd:]
	}
	return nil
}

func sameTime(a, b *time.Time) bool {
	return (a == nil) == (b == nil) && (a == nil || a.Equal(*b))
}

// membersDiff describes added (+), removed (-) and re-dated (~) members, for the audit log.
func membersDiff(old, next map[string]*time.Time) string {
	until := func(t *time.Time) string {
		if t == nil {
			return ""
		}
		return " until " + t.UTC().Format(time.RFC3339)
	}
	var parts []string
	for e, t := range next {
		prev, was := old[e]
		switch {
		case !was:
			parts = append(parts, "+"+e+until(t))
		case !sameTime(prev, t):
			if t == nil {
				parts = append(parts, "~"+e+" no expiry")
			} else {
				parts = append(parts, "~"+e+until(t))
			}
		}
	}
	for e := range old {
		if _, ok := next[e]; !ok {
			parts = append(parts, "-"+e)
		}
	}
	sort.Slice(parts, func(i, j int) bool { return parts[i][1:] < parts[j][1:] })
	return strings.Join(parts, ", ")
}

func sortedKeys[V any](m map[string]V) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

const NoticeWindow = 7 * 24 * time.Hour

type ExpiringMembership struct {
	Group     string    `json:"group"`
	User      string    `json:"user"`
	ExpiresAt time.Time `json:"expires_at"`
}

func (s *Service) ExpiringMemberships(ctx context.Context, d time.Duration) ([]ExpiringMembership, error) {
	gs, err := s.ListGroups(ctx)
	if err != nil {
		return nil, err
	}
	now := s.now()
	out := []ExpiringMembership{}
	for _, g := range gs {
		for _, m := range g.Members {
			if m.ExpiresAt != nil && m.ExpiresAt.After(now) && !m.ExpiresAt.After(now.Add(d)) {
				out = append(out, ExpiringMembership{Group: g.ID, User: m.User, ExpiresAt: *m.ExpiresAt})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ExpiresAt.Before(out[j].ExpiresAt) })
	return out, nil
}

// WarnExpiring logs a warning for every account and membership that ends within NoticeWindow, now and then every
// interval until ctx ends.
func (s *Service) WarnExpiring(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		if users, err := s.ListUsers(ctx, NoticeWindow); err != nil {
			slog.Error("iam: expiry check failed", "err", err)
		} else {
			for _, u := range users {
				slog.Warn("iam: account expires soon", "email", u.Email, "expires_at", u.ExpiresAt)
			}
		}
		if ms, err := s.ExpiringMemberships(ctx, NoticeWindow); err != nil {
			slog.Error("iam: expiry check failed", "err", err)
		} else {
			for _, m := range ms {
				slog.Warn("iam: group membership expires soon", "group", m.Group, "email", m.User, "expires_at", m.ExpiresAt)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Groups returns the ids of the groups principal is a member of now.
func (s *Service) Groups(ctx context.Context, principal string) ([]string, error) {
	if !strings.HasPrefix(principal, "user:") {
		return []string{}, nil
	}
	objs, err := s.authz.Backend().ListObjects(ctx, principal, "member", "group")
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(objs))
	for _, o := range objs {
		_, id := authz.SplitObject(o)
		out = append(out, id)
	}
	sort.Strings(out)
	return out, nil
}

const AllApps = "*"

// Apps returns the console apps principal may open: ["*"] for every app.
func (s *Service) Apps(ctx context.Context, principal string) ([]string, error) {
	if !strings.HasPrefix(principal, "user:") {
		return []string{}, nil
	}
	all, err := s.authz.CheckRelation(ctx, principal, "app_user", authz.Platform)
	if err != nil {
		return nil, err
	}
	if all {
		return []string{AllApps}, nil
	}
	objs, err := s.authz.Backend().ListObjects(ctx, principal, "app_user", "app")
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, len(objs))
	for _, o := range objs {
		_, id := authz.SplitObject(o)
		out = append(out, id)
	}
	sort.Strings(out)
	return out, nil
}
