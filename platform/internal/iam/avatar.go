package iam

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png" // decoders for uploads
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Profile pictures. An upload is decoded, cropped to its centre square, scaled to AvatarSize and encoded
// again as JPEG: whatever metadata the original carried (location, camera) does not survive.
const (
	AvatarSize     = 256
	AvatarMaxBytes = 5 << 20
	// MaxAvatarVersions is how many people one request may ask about.
	MaxAvatarVersions = 100
	avatarMaxSide     = 8000 // refuse huge images before decoding them
)

var (
	ErrAvatarFormat = errors.New("a profile picture must be a JPEG or PNG image")
	ErrAvatarLarge  = errors.New("a profile picture must be at most 5 MB and 8000 pixels a side")
	ErrNoAvatar     = errors.New("no profile picture")
)

// NormaliseAvatar turns an uploaded image into the stored square JPEG.
func NormaliseAvatar(data []byte) ([]byte, error) {
	if len(data) > AvatarMaxBytes {
		return nil, ErrAvatarLarge
	}
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || (format != "jpeg" && format != "png") {
		return nil, ErrAvatarFormat
	}
	if cfg.Width > avatarMaxSide || cfg.Height > avatarMaxSide || cfg.Width < 1 || cfg.Height < 1 {
		return nil, ErrAvatarLarge
	}
	src, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, ErrAvatarFormat
	}
	b := src.Bounds()
	side := min(b.Dx(), b.Dy())
	x0, y0 := b.Min.X+(b.Dx()-side)/2, b.Min.Y+(b.Dy()-side)/2
	out := image.NewRGBA(image.Rect(0, 0, AvatarSize, AvatarSize))
	// Area average: each output pixel is the mean of the source pixels it covers (or the nearest, when enlarging).
	for oy := 0; oy < AvatarSize; oy++ {
		sy0 := y0 + oy*side/AvatarSize
		sy1 := max(sy0+1, y0+(oy+1)*side/AvatarSize)
		for ox := 0; ox < AvatarSize; ox++ {
			sx0 := x0 + ox*side/AvatarSize
			sx1 := max(sx0+1, x0+(ox+1)*side/AvatarSize)
			var r, g, bl, n uint64
			for sy := sy0; sy < sy1; sy++ {
				for sx := sx0; sx < sx1; sx++ {
					cr, cg, cb, _ := src.At(sx, sy).RGBA()
					r, g, bl, n = r+uint64(cr), g+uint64(cg), bl+uint64(cb), n+1
				}
			}
			out.Set(ox, oy, color.RGBA{uint8(r / n >> 8), uint8(g / n >> 8), uint8(bl / n >> 8), 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, out, &jpeg.Options{Quality: 85}); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func lowerEmail(e string) string { return strings.ToLower(strings.TrimSpace(e)) }

// SetAvatar stores a user's picture. actor is who did it (the user, or an admin removing one).
func (s *Service) SetAvatar(ctx context.Context, actor, email string, data []byte) error {
	img, err := NormaliseAvatar(data)
	if err != nil {
		return err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `INSERT INTO user_avatars (user_id, content, updated_at)
		SELECT id, $2, now() FROM users WHERE email = $1
		ON CONFLICT (user_id) DO UPDATE SET content = EXCLUDED.content, updated_at = now()`, lowerEmail(email), img)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	if err := s.audit(ctx, tx, actor, "avatar.update", userName(lowerEmail(email)), ""); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RemoveAvatar deletes a user's picture; removing one that is not there is not an error.
func (s *Service) RemoveAvatar(ctx context.Context, actor, email string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `DELETE FROM user_avatars WHERE user_id = (SELECT id FROM users WHERE email = $1)`, lowerEmail(email))
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		if err := s.audit(ctx, tx, actor, "avatar.remove", userName(lowerEmail(email)), ""); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// Avatar returns a user's picture and when it was last changed.
func (s *Service) Avatar(ctx context.Context, email string) ([]byte, time.Time, error) {
	var img []byte
	var at time.Time
	err := s.db.QueryRow(ctx, `SELECT a.content, a.updated_at FROM user_avatars a JOIN users u ON u.id = a.user_id WHERE u.email = $1`, lowerEmail(email)).Scan(&img, &at)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, time.Time{}, ErrNoAvatar
	}
	return img, at, err
}

// AvatarVersions returns, for those of these people who have a picture, when it last changed in Unix milliseconds.
func (s *Service) AvatarVersions(ctx context.Context, emails []string) (map[string]int64, error) {
	lower := make([]string, len(emails))
	for i, e := range emails {
		lower[i] = lowerEmail(e)
	}
	rows, err := s.db.Query(ctx, `SELECT u.email, (extract(epoch FROM a.updated_at) * 1000)::bigint
		FROM user_avatars a JOIN users u ON u.id = a.user_id WHERE u.email = ANY($1)`, lower)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var email string
		var version int64
		if err := rows.Scan(&email, &version); err != nil {
			return nil, err
		}
		out[email] = version
	}
	return out, rows.Err()
}
