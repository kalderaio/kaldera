package events

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/openkaldera/kaldera/platform/internal/audittrail"
	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/uploads"
)

const (
	maxFileBytes  = 25 << 20
	maxEventFiles = 50
	maxFilename   = 200
	maxReason     = 500
)

var (
	errTooLarge  = fmt.Errorf("a file may be at most %d MB", maxFileBytes>>20)
	errFilesFull = fmt.Errorf("an event holds at most %d files", maxEventFiles)
)

var fileKinds = map[string]string{
	"image/jpeg":      "photo",
	"image/png":       "photo",
	"application/pdf": "document",
	"text/plain":      "document",
	"text/csv":        "document",
}

// uploadSlots bounds the memory that files being received hold.
var uploadSlots = make(chan struct{}, 8)

// EventFile is a photo or document added to an event.
type EventFile struct {
	ID               string     `json:"id"`
	Kind             string     `json:"kind"`
	Filename         string     `json:"filename"`
	ContentType      string     `json:"content_type"`
	Size             int64      `json:"size"`
	SHA256           string     `json:"sha256"`
	CapturedAt       *time.Time `json:"captured_at,omitempty"`
	Camera           string     `json:"camera"`
	MetadataStripped bool       `json:"metadata_stripped"`
	Uploaded         time.Time  `json:"uploaded"`
	Uploader         string     `json:"uploader"`
	Removable        bool       `json:"removable"`

	principal string
}

const fileCols = `id::text, kind, filename, content_type, size, sha256, captured_at, camera, metadata_stripped, uploaded_at,
	uploader, uploader_principal`

func scanFile(r pgx.CollectableRow) (EventFile, error) {
	var f EventFile
	err := r.Scan(&f.ID, &f.Kind, &f.Filename, &f.ContentType, &f.Size, &f.SHA256, &f.CapturedAt, &f.Camera, &f.MetadataStripped,
		&f.Uploaded, &f.Uploader, &f.principal)
	f.Uploaded = f.Uploaded.UTC()
	if f.CapturedAt != nil {
		at := f.CapturedAt.UTC()
		f.CapturedAt = &at
	}
	return f, err
}

func fileRows(ctx context.Context, q querier, where string, args ...any) ([]EventFile, error) {
	rows, err := q.Query(ctx, `SELECT `+fileCols+` FROM event_files WHERE `+where+` ORDER BY uploaded_at, id`, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, scanFile)
}

func fileOf(ctx context.Context, q querier, event, id string) (EventFile, error) {
	if _, err := uuid.Parse(id); err != nil {
		return EventFile{}, ErrNotFound
	}
	fs, err := fileRows(ctx, q, `event_id = $1 AND id = $2`, event, id)
	if err == nil && len(fs) == 0 {
		err = ErrNotFound
	}
	if err != nil {
		return EventFile{}, err
	}
	return fs[0], nil
}

// Files returns an event's files, oldest first.
func (s *Store) Files(ctx context.Context, event string) ([]EventFile, error) {
	return fileRows(ctx, s.db, `event_id = $1`, event)
}

// File returns one file of an event with its content.
func (s *Store) File(ctx context.Context, event, id string) (EventFile, []byte, error) {
	f, err := fileOf(ctx, s.db, event, id)
	if err != nil {
		return f, nil, err
	}
	var content []byte
	err = s.db.QueryRow(ctx, `SELECT content FROM event_file_contents WHERE sha256 = $1`, f.SHA256).Scan(&content)
	if errors.Is(err, pgx.ErrNoRows) {
		err = ErrNotFound
	}
	return f, content, err
}

// lockEvent serialises changes to an event's files; a deleted event takes none.
func lockEvent(ctx context.Context, tx pgx.Tx, event string) error {
	var deleted bool
	err := tx.QueryRow(ctx, `SELECT deleted_at IS NOT NULL FROM events WHERE id = $1 FOR UPDATE`, event).Scan(&deleted)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && deleted {
		return ErrNotFound
	}
	return err
}

// AddFile stores a file on an event. A file the event already holds is returned as it is, with false.
func (s *Store) AddFile(ctx context.Context, event string, f EventFile, content []byte) (EventFile, bool, error) {
	sum := sha256.Sum256(content)
	f.ID, f.SHA256, f.Size = uuid.New().String(), hex.EncodeToString(sum[:]), int64(len(content))
	added := false
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockEvent(ctx, tx, event); err != nil {
			return err
		}
		held, err := fileRows(ctx, tx, `event_id = $1`, event)
		if err != nil {
			return err
		}
		for _, h := range held {
			if h.SHA256 == f.SHA256 {
				f = h
				return nil
			}
		}
		if len(held) >= maxEventFiles {
			return errFilesFull
		}
		// The no-op update locks content already stored, so a removal elsewhere cannot drop it meanwhile.
		if _, err := tx.Exec(ctx, `INSERT INTO event_file_contents (sha256, content) VALUES ($1, $2)
			ON CONFLICT (sha256) DO UPDATE SET sha256 = excluded.sha256`, f.SHA256, content); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO event_files (id, event_id, kind, filename, content_type, size, sha256, captured_at,
			camera, metadata_stripped, uploader, uploader_principal) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
			f.ID, event, f.Kind, f.Filename, f.ContentType, f.Size, f.SHA256, f.CapturedAt, f.Camera, f.MetadataStripped, f.Uploader,
			f.principal); err != nil {
			return err
		}
		added = true
		f, err = fileOf(ctx, tx, event, f.ID)
		return err
	})
	return f, added, err
}

// RemoveFile deletes a file from an event, and its content once no event holds it.
func (s *Store) RemoveFile(ctx context.Context, event, id string, allow func(EventFile) error) (EventFile, error) {
	var f EventFile
	err := s.inTx(ctx, func(tx pgx.Tx) error {
		if err := lockEvent(ctx, tx, event); err != nil {
			return err
		}
		var err error
		if f, err = fileOf(ctx, tx, event, id); err != nil {
			return err
		}
		if err := allow(f); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM event_files WHERE id = $1`, id); err != nil {
			return err
		}
		// Locked first, so the check below sees a file added at the same moment.
		if _, err := tx.Exec(ctx, `SELECT 1 FROM event_file_contents WHERE sha256 = $1 FOR UPDATE`, f.SHA256); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM event_file_contents c WHERE sha256 = $1
			AND NOT EXISTS (SELECT 1 FROM event_files f WHERE f.sha256 = c.sha256)`, f.SHA256)
		return err
	})
	return f, err
}

func copyFiles(ctx context.Context, tx pgx.Tx, from, to string) error {
	_, err := tx.Exec(ctx, `INSERT INTO event_files (id, event_id, kind, filename, content_type, size, sha256, captured_at, camera,
		metadata_stripped, uploaded_at, uploader, uploader_principal)
		SELECT gen_random_uuid(), $2, kind, filename, content_type, size, sha256, captured_at, camera, metadata_stripped, uploaded_at,
		uploader, uploader_principal FROM event_files WHERE event_id = $1`, from, to)
	return err
}

func (a *API) mountFiles(mux *http.ServeMux) {
	mux.HandleFunc("GET /v1/events/{id}/files", a.listFiles)
	mux.HandleFunc("POST /v1/events/{id}/files", a.addFile)
	mux.HandleFunc("GET /v1/events/{id}/files/{file}/content", a.fileContent)
	mux.HandleFunc("DELETE /v1/events/{id}/files/{file}", a.removeFile)
}

func removable(f EventFile, t auth.Token, r rights) bool {
	return r[permEventReview] || r[permEventUpdate] && f.principal == t.Principal
}

func (a *API) listFiles(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	e, c, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventGet, permEventUpdate, permEventReview)
	if err != nil {
		fail(w, err)
		return
	}
	fs, err := a.Store.Files(r.Context(), e.ID)
	if err != nil {
		fail(w, err)
		return
	}
	open := e.DeletedAt == nil && c.ArchivedAt == nil
	for i := range fs {
		fs[i].Removable = open && removable(fs[i], t, rs)
	}
	if fs == nil {
		fs = []EventFile{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": fs, "can_add": open && (rs[permEventUpdate] || rs[permEventReview])})
}

func (a *API) addFile(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	e, _, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventUpdate, permEventReview)
	if err == nil && e.DeletedAt != nil {
		err = ErrNotFound
	}
	if err != nil {
		fail(w, err)
		return
	}
	select {
	case uploadSlots <- struct{}{}:
		defer func() { <-uploadSlots }()
	case <-r.Context().Done():
		return
	}
	f, content, err := a.readFile(w, r, e)
	if err != nil {
		fail(w, err)
		return
	}
	f.Uploader, f.principal = t.Subject, t.Principal
	f, added, err := a.Store.AddFile(r.Context(), e.ID, f, content)
	if err != nil {
		fail(w, err)
		return
	}
	f.Removable = removable(f, t, rs)
	audittrail.Describe(r.Context(), e.Name, "file", f.Filename, "sha256", f.SHA256, "camera", f.Camera)
	code := http.StatusOK
	if added {
		code = http.StatusCreated
	}
	writeJSON(w, code, f)
}

// readFile reads and checks an upload.
func (a *API) readFile(w http.ResponseWriter, r *http.Request, e Event) (EventFile, []byte, error) {
	var f EventFile
	q := r.URL.Query()
	f.Filename = strings.TrimSpace(q.Get("filename"))
	if f.Filename == "" || !utf8.ValidString(f.Filename) || utf8.RuneCountInString(f.Filename) > maxFilename ||
		strings.ContainsAny(f.Filename, `/\`) || strings.ContainsFunc(f.Filename, unicode.IsControl) {
		return f, nil, invalid("filename must be a plain file name of at most %d characters", maxFilename)
	}
	f.ContentType, _, _ = mime.ParseMediaType(r.Header.Get("Content-Type"))
	if f.Kind = fileKinds[f.ContentType]; f.Kind == "" {
		return f, nil, fmt.Errorf("%w: send a JPEG or PNG picture, a PDF, or a text or CSV file", uploads.ErrUnsupported)
	}
	latest := time.Now().Add(5 * time.Minute)
	if v := q.Get("captured_at"); v != "" {
		at, err := time.Parse(time.RFC3339, v)
		if err != nil || at.After(latest) {
			return f, nil, invalid("captured_at must be an RFC 3339 time, not in the future")
		}
		f.CapturedAt = &at
	}
	if f.Camera = q.Get("camera"); f.Camera != "" && (f.Kind != "photo" || f.CapturedAt == nil || !strings.HasPrefix(f.Camera, "FDSN:") || len(f.Camera) > 64) {
		return f, nil, invalid("camera must be a stream ID, for a picture with captured_at")
	}
	if r.ContentLength > maxFileBytes {
		return f, nil, errTooLarge
	}
	content, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxFileBytes))
	var large *http.MaxBytesError
	switch {
	case errors.As(err, &large):
		return f, nil, errTooLarge
	case err != nil:
		return f, nil, invalid("the file did not arrive whole")
	case len(content) == 0:
		return f, nil, invalid("the file is empty")
	}
	if err := uploads.CheckMagic(content, f.ContentType); err != nil {
		return f, nil, err
	}
	if f.Kind != "photo" {
		return f, content, nil
	}
	if f.CapturedAt == nil {
		loc := time.UTC
		if v, ok := a.cfg().byID()[e.Volcano]; ok && v.loc != nil {
			loc = v.loc
		}
		if at, ok := uploads.ReadExif(content).Time(loc); ok && !at.After(latest) {
			f.CapturedAt = &at
		}
	}
	content, err = uploads.Strip(content, f.ContentType)
	if err != nil {
		return f, nil, fmt.Errorf("%w: %v", uploads.ErrUnsupported, err)
	}
	f.MetadataStripped = true
	return f, content, nil
}

func (a *API) fileContent(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	e, _, _, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventGet)
	if err != nil {
		fail(w, err)
		return
	}
	f, content, err := a.Store.File(r.Context(), e.ID, r.PathValue("file"))
	if err != nil {
		fail(w, err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", f.ContentType)
	h.Set("Content-Length", strconv.Itoa(len(content)))
	h.Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": f.Filename}))
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	_, _ = w.Write(content)
}

func (a *API) removeFile(w http.ResponseWriter, r *http.Request) {
	t, ok := a.Auth.Require(w, r, anyToken)
	if !ok {
		return
	}
	var in struct {
		Reason string `json:"reason"`
	}
	err := decode(r, &in)
	if in.Reason = strings.TrimSpace(in.Reason); err == nil && (in.Reason == "" || utf8.RuneCountInString(in.Reason) > maxReason) {
		err = invalid("reason is required, at most %d characters", maxReason)
	}
	if err != nil {
		fail(w, err)
		return
	}
	e, _, rs, err := a.eventIn(r.Context(), t, r.PathValue("id"), permEventUpdate, permEventReview)
	if err != nil {
		fail(w, err)
		return
	}
	f, err := a.Store.RemoveFile(r.Context(), e.ID, r.PathValue("file"), func(f EventFile) error {
		if !removable(f, t, rs) {
			return fmt.Errorf("%w: removing another's file needs %s", errForbidden, reviewNeed)
		}
		return nil
	})
	if err != nil {
		fail(w, err)
		return
	}
	audittrail.Describe(r.Context(), e.Name, "file", f.Filename, "sha256", f.SHA256, "reason", in.Reason)
	w.WriteHeader(http.StatusNoContent)
}
