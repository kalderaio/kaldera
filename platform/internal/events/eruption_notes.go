package events

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Eruption notes: what a person on duty saw or decided, in a line. They are only added, never changed. A full
// observation (weather, visibility, plume) belongs in the logbook.

const maxNoteText = 500

// EruptionNote is one line.
type EruptionNote struct {
	ID        string    `json:"id"`
	Volcano   string    `json:"volcano"`
	At        time.Time `json:"at"`
	Kind      string    `json:"kind"` // seen or decided
	Text      string    `json:"text"`
	Author    string    `json:"author"`
	CreatedAt time.Time `json:"created_at"`
}

const noteCols = `id, volcano, at, kind, text, author, created_at`

func scanNote(r pgx.CollectableRow) (EruptionNote, error) {
	var n EruptionNote
	var id uuid.UUID
	err := r.Scan(&id, &n.Volcano, &n.At, &n.Kind, &n.Text, &n.Author, &n.CreatedAt)
	n.ID, n.At, n.CreatedAt = id.String(), n.At.UTC(), n.CreatedAt.UTC()
	return n, err
}

func (s *Store) queryNotes(ctx context.Context, where string, args ...any) ([]EruptionNote, error) {
	rows, err := s.db.Query(ctx, `SELECT `+noteCols+` FROM eruption_notes WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanNote)
}

// EruptionNotes lists a volcano's notes since a time, newest first.
func (s *Store) EruptionNotes(ctx context.Context, volcano string, since time.Time, limit int) ([]EruptionNote, error) {
	return s.queryNotes(ctx, `volcano = $1 AND at >= $2 ORDER BY at DESC, created_at DESC LIMIT $3`, volcano, since, limit)
}

func (s *Store) noteByID(ctx context.Context, id string) (EruptionNote, error) {
	ns, err := s.queryNotes(ctx, `id = $1`, id)
	if err == nil && len(ns) == 0 {
		err = ErrNotFound
	}
	if err != nil {
		return EruptionNote{}, err
	}
	return ns[0], nil
}

// AddEruptionNote records a note; at zero means now.
func (s *Store) AddEruptionNote(ctx context.Context, n EruptionNote, now time.Time) (EruptionNote, error) {
	n.Text = strings.TrimSpace(n.Text)
	if n.At.IsZero() {
		n.At = now
	}
	switch {
	case n.Kind != "seen" && n.Kind != "decided":
		return n, invalid("kind must be seen or decided")
	case n.Text == "" || len([]rune(n.Text)) > maxNoteText:
		return n, invalid("text must be 1 to %d characters", maxNoteText)
	case n.At.After(now.Add(time.Minute)):
		return n, invalid("at is in the future")
	}
	n.ID = uuid.NewString()
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO eruption_notes (id, volcano, at, kind, text, author) VALUES ($1, $2, $3, $4, $5, $6)`,
			n.ID, n.Volcano, n.At, n.Kind, n.Text, n.Author); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `SELECT pg_notify($1, $2)`, notifyChannel, "eruption-note:"+n.ID+" add")
		return err
	})
	if err != nil {
		return n, err
	}
	return s.noteByID(ctx, n.ID)
}

func (a *API) listNotes(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.require(w, r, permEruptionsRead, mainName); !ok {
		return
	}
	q := r.URL.Query()
	v, err := a.volcano(q.Get("volcano"))
	if err != nil {
		fail(w, err)
		return
	}
	since := time.Now().UTC().Add(-24 * time.Hour)
	if s := q.Get("start"); s != "" {
		if since, err = time.Parse(time.RFC3339, s); err != nil {
			fail(w, invalid("start must be RFC 3339"))
			return
		}
	}
	limit := 200
	if s := q.Get("limit"); s != "" {
		if limit, err = strconv.Atoi(s); err != nil || limit < 1 || limit > 1000 {
			fail(w, invalid("limit must be 1 to 1000"))
			return
		}
	}
	ns, err := a.Store.EruptionNotes(r.Context(), v.ID, since, limit)
	if err != nil {
		fail(w, err)
		return
	}
	if ns == nil {
		ns = []EruptionNote{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notes": ns})
}

func (a *API) addNote(w http.ResponseWriter, r *http.Request) {
	t, ok := a.person(w, r, permEruptionsNote)
	if !ok {
		return
	}
	var in struct {
		Volcano string    `json:"volcano"`
		At      time.Time `json:"at"`
		Kind    string    `json:"kind"`
		Text    string    `json:"text"`
	}
	if err := decode(r, &in); err != nil {
		fail(w, err)
		return
	}
	v, err := a.volcano(in.Volcano)
	if err != nil {
		fail(w, err)
		return
	}
	n, err := a.Store.AddEruptionNote(r.Context(), EruptionNote{Volcano: v.ID, At: in.At, Kind: in.Kind, Text: in.Text, Author: t.Subject}, time.Now().UTC())
	if err != nil {
		fail(w, err)
		return
	}
	writeJSON(w, http.StatusCreated, n)
}
