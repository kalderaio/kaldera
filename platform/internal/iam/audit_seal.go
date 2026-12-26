package iam

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Every entry of the audit trail is sealed: an HMAC over its content and the seal before it, with a key derived from
// IAM's MFA key. Someone with only the database can change rows, but cannot seal them again.

const (
	auditFullEvery  = time.Hour
	auditHeadEvery  = time.Minute
	auditMinBetween = 10 * time.Second
	auditMaxListed  = 20
	// auditAccept is an entry an operator adds after looking into a broken trail; it says how many findings it covers.
	auditAccept = "audit.accept"
)

type auditSeals struct {
	key []byte

	checking sync.Mutex // one check at a time
	mu       sync.Mutex
	seen     auditHead // the newest entry this process has seen, to notice when entries are taken off the end
	last     AuditIntegrity
}

type auditHead struct {
	seq  int64
	seal []byte
	at   time.Time
}

type sealedEntry struct {
	id      string // the sender's id; "" for IAM's own
	at      time.Time
	service string
	actor   string
	via     string
	action  string
	target  string
	detail  string
}

func (s *Service) seal(prev []byte, seq int64, e sealedEntry) []byte {
	content, _ := json.Marshal([]any{seq, e.at.UnixMicro(), e.service, e.id, e.actor, e.via, e.action, e.target, e.detail})
	m := hmac.New(sha256.New, s.seals.key)
	m.Write(prev)
	m.Write(content)
	return m.Sum(nil)
}

// appendSealed adds entries in tx, or in a transaction of its own when tx is the pool. The trail stays locked until the
// transaction ends, so keep it short.
func (s *Service) appendSealed(ctx context.Context, tx dbtx, entries []sealedEntry) error {
	if pool, ok := tx.(*pgxpool.Pool); ok {
		return pgx.BeginFunc(ctx, pool, func(own pgx.Tx) error { return s.appendSealed(ctx, own, entries) })
	}
	var head auditHead
	if err := tx.QueryRow(ctx, `SELECT seq, seal, now() FROM audit_head WHERE id = 1 FOR UPDATE`).Scan(&head.seq, &head.seal, &head.at); err != nil {
		return fmt.Errorf("audit trail: %w", err)
	}
	for _, e := range entries {
		if e.id != "" {
			var kept bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM audit_events WHERE entry_id = $1)`, e.id).Scan(&kept); err != nil {
				return err
			}
			if kept {
				continue
			}
		}
		if e.at.IsZero() {
			e.at = head.at
		}
		e.at = e.at.Truncate(time.Microsecond)
		seq := head.seq + 1
		seal := s.seal(head.seal, seq, e)
		if _, err := tx.Exec(ctx, `INSERT INTO audit_events (entry_id, at, service, actor, via, action, target, detail, seq, seal)
			VALUES (NULLIF($1, ''), $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
			e.id, e.at, e.service, e.actor, e.via, e.action, e.target, e.detail, seq, seal); err != nil {
			return err
		}
		head.seq, head.seal = seq, seal
	}
	_, err := tx.Exec(ctx, `UPDATE audit_head SET seq = $1, seal = $2 WHERE id = 1`, head.seq, head.seal)
	return err
}

// AuditProblem is one place where the trail is not as IAM wrote it.
type AuditProblem struct {
	// Kind: changed (an entry's content), removed (entries missing after Seq), added (a row IAM did not write) or end
	// (the newest entries are missing or replaced, from Seq on).
	Kind string     `json:"kind"`
	Seq  int64      `json:"seq,omitempty"`
	At   *time.Time `json:"at,omitempty"`
}

// AuditIntegrity is the result of checking the whole trail.
type AuditIntegrity struct {
	Status    string         `json:"status"` // pending (not checked yet), intact or broken
	CheckedAt *time.Time     `json:"checked_at,omitempty"`
	Entries   int64          `json:"entries"`
	Seq       int64          `json:"seq"`
	Seal      string         `json:"seal"`
	Found     int            `json:"found"`
	Accepted  int            `json:"accepted"` // problems an operator has looked into
	Problems  []AuditProblem `json:"problems"` // the first ones

	// inside counts the problems within the trail, accepted or not; a new acceptance covers this many.
	inside int
}

func (r *AuditIntegrity) add(p AuditProblem) {
	r.Found++
	if len(r.Problems) < auditMaxListed {
		r.Problems = append(r.Problems, p)
	}
}

var knownProblems = regexp.MustCompile(`^known=([0-9]+) `)

// CheckAudit reads the whole trail and recomputes every seal.
func (s *Service) CheckAudit(ctx context.Context) (AuditIntegrity, error) {
	s.seals.checking.Lock()
	defer s.seals.checking.Unlock()
	s.seals.mu.Lock()
	seen, last := s.seals.seen, s.seals.last
	s.seals.mu.Unlock()
	if last.CheckedAt != nil && time.Since(*last.CheckedAt) < auditMinBetween {
		return last, nil
	}

	now := time.Now().UTC()
	r := AuditIntegrity{CheckedAt: &now, Problems: []AuditProblem{}}
	var head auditHead
	// The last acceptance: when, how many problems it covers, and the findings of the entries after it.
	var accepted time.Time
	var known int
	after := AuditIntegrity{Problems: []AuditProblem{}}
	opts := pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}
	err := pgx.BeginTxFunc(ctx, s.db, opts, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT seq, seal, now() FROM audit_head WHERE id = 1`).Scan(&head.seq, &head.seal, &head.at); err != nil {
			return err
		}
		rows, err := tx.Query(ctx, `SELECT seq, seal, coalesce(entry_id, ''), at, service, actor, via, action, target, detail
			FROM audit_events WHERE seq IS NOT NULL ORDER BY seq`)
		if err != nil {
			return err
		}
		defer rows.Close()
		var prev auditHead
		var atSeen []byte
		for rows.Next() {
			var e sealedEntry
			var seq int64
			var seal []byte
			if err := rows.Scan(&seq, &seal, &e.id, &e.at, &e.service, &e.actor, &e.via, &e.action, &e.target, &e.detail); err != nil {
				return err
			}
			r.Entries++
			at := e.at.UTC()
			problem := func(kind string, seq int64) {
				p := AuditProblem{Kind: kind, Seq: seq, At: &at}
				r.add(p)
				after.add(p)
			}
			// After a gap the seal before this entry is unknown, so the gap is the finding.
			if seq != prev.seq+1 {
				problem("removed", prev.seq)
			} else if !hmac.Equal(seal, s.seal(prev.seal, seq, e)) {
				problem("changed", seq)
			} else if m := knownProblems.FindStringSubmatch(e.detail); m != nil && e.service == "iam" && e.action == auditAccept {
				known, _ = strconv.Atoi(m[1])
				accepted, after = e.at, AuditIntegrity{Problems: []AuditProblem{}}
			}
			if seq == seen.seq {
				atSeen = seal
			}
			prev = auditHead{seq: seq, seal: seal}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		var added int
		var first *time.Time
		if err := tx.QueryRow(ctx, `SELECT count(*), min(at) FROM audit_events WHERE seq IS NULL`).Scan(&added, &first); err != nil {
			return err
		}
		if added > 0 {
			r.add(AuditProblem{Kind: "added", At: first})
			r.Found += added - 1
		}
		r.inside = r.Found
		if covered := r.Found - after.Found; covered > 0 && covered <= known {
			r.Found, r.Problems, r.Accepted = after.Found, after.Problems, covered
		}
		if prev.seq != head.seq || !hmac.Equal(prev.seal, head.seal) {
			r.add(AuditProblem{Kind: "end", Seq: prev.seq})
		} else if seen.seq > 0 && !hmac.Equal(atSeen, seen.seal) && !accepted.After(seen.at) {
			r.add(AuditProblem{Kind: "end", Seq: min(prev.seq, seen.seq)})
		}
		return nil
	})
	if err != nil {
		return AuditIntegrity{}, fmt.Errorf("check the audit trail: %w", err)
	}
	r.Seq, r.Seal, r.Status = head.seq, hex.EncodeToString(head.seal), "intact"
	if r.Found > 0 {
		r.Status = "broken"
	}

	s.seals.mu.Lock()
	s.seals.last = r
	if r.Status == "intact" {
		s.seals.seen = head
	}
	s.seals.mu.Unlock()
	if r.Status == "broken" {
		slog.Error("iam: the audit trail was changed outside IAM", "found", r.Found, "first", r.Problems[0].Kind, "seq", r.Problems[0].Seq)
	} else {
		// The log is kept outside this database, so an old line shows whether the trail still holds what it held then.
		slog.Info("iam: audit trail checkpoint", "seq", r.Seq, "seal", r.Seal, "accepted", r.Accepted)
	}
	return r, nil
}

// headMoved notes the newest entry, and reports whether the one noted before is still in place.
func (s *Service) headMoved(ctx context.Context) (bool, error) {
	s.seals.mu.Lock()
	seen, broken := s.seals.seen, s.seals.last.Status == "broken"
	s.seals.mu.Unlock()
	var head auditHead
	var atSeen []byte
	err := s.db.QueryRow(ctx, `SELECT seq, seal, now(), (SELECT seal FROM audit_events WHERE seq = $1) FROM audit_head WHERE id = 1`, seen.seq).
		Scan(&head.seq, &head.seal, &head.at, &atSeen)
	if err != nil {
		return false, err
	}
	if seen.seq > 0 && !hmac.Equal(atSeen, seen.seal) {
		return false, nil
	}
	if !broken {
		s.seals.mu.Lock()
		s.seals.seen = head
		s.seals.mu.Unlock()
	}
	return true, nil
}

// WatchAudit checks the whole trail at start and every hour, and its newest entry every minute, until ctx ends.
func (s *Service) WatchAudit(ctx context.Context) {
	t := time.NewTicker(auditHeadEvery)
	defer t.Stop()
	var checked time.Time
	for {
		full := time.Since(checked) >= auditFullEvery
		if !full {
			ok, err := s.headMoved(ctx)
			if err != nil && ctx.Err() == nil {
				slog.Error("iam: the audit trail could not be read", "err", err)
			}
			full = err == nil && !ok && s.AuditStatus().Status != "broken"
		}
		if full {
			if _, err := s.CheckAudit(ctx); err == nil {
				checked = time.Now()
			} else if ctx.Err() == nil {
				slog.Error("iam: the audit trail could not be checked", "err", err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

func (s *Service) AuditStatus() AuditIntegrity {
	s.seals.mu.Lock()
	defer s.seals.mu.Unlock()
	if s.seals.last.CheckedAt == nil {
		return AuditIntegrity{Status: "pending", Problems: []AuditProblem{}}
	}
	return s.seals.last
}

// AcceptAudit records that an operator looked into what is wrong with the trail. The findings stay in it; checks count
// them as accepted, and report any more. Entries go on from the last one there is.
func (s *Service) AcceptAudit(ctx context.Context, reason string) error {
	if reason == "" {
		return errors.New("a reason is required")
	}
	r, err := s.CheckAudit(ctx)
	if err != nil {
		return err
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE audit_head h SET seq = e.seq, seal = coalesce(e.seal, '')
			FROM (SELECT seq, seal FROM audit_events WHERE seq IS NOT NULL ORDER BY seq DESC LIMIT 1) e WHERE h.id = 1`); err != nil {
			return err
		}
		return s.audit(ctx, tx, "service:iam", auditAccept, platformName, fmt.Sprintf("known=%d reason=%s", r.inside, clip(reason, 500)))
	})
}

func (s *Service) auditIntegrity(w http.ResponseWriter, _ *http.Request, _ string) {
	writeJSON(w, http.StatusOK, s.AuditStatus())
}

func (s *Service) verifyAudit(w http.ResponseWriter, r *http.Request, _ string) {
	res, err := s.CheckAudit(r.Context())
	if err != nil {
		slog.Error("iam: the audit trail could not be checked", "err", err)
		writeError(w, http.StatusServiceUnavailable, "could not check the audit trail")
		return
	}
	writeJSON(w, http.StatusOK, res)
}
