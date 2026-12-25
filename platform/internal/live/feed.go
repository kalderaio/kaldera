// Package live keeps camera feed settings, writes them into the MediaMTX relay, and decides who may watch.
package live

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
)

// PathPrefix: relay paths outside it are not managed here.
const PathPrefix = "live/"

var ErrNotFound = errors.New("live: no such feed")

var ErrInvalid = errors.New("invalid feed")

type Feed struct {
	ID        string `json:"id"`
	SiteID    string `json:"site_id"`
	AssetID   string `json:"asset_id,omitempty"`
	Label     string `json:"label"`
	SourceURL string `json:"source_url"` // without credentials
	Username  string `json:"username,omitempty"`
	Transport string `json:"transport"` // automatic, tcp or udp (RTSP sources)
	// SubSourceURL is the camera's low-resolution stream for grids and thumbnails, with the same credentials.
	SubSourceURL string `json:"sub_source_url,omitempty"`
	// Warm keeps the relay pulling while nobody watches.
	Warm bool `json:"warm"`
	// JitterMs is the player's playback buffer target.
	JitterMs int  `json:"jitter_ms"`
	HLS      bool `json:"hls"`
	// StillSID is the archive stream whose latest still stands in until the video plays; empty means the
	// stills of the station at the feed's site.
	StillSID  string    `json:"still_sid,omitempty"`
	UpdatedAt time.Time `json:"updated_at"`
	UpdatedBy string    `json:"updated_by"`
	// Sealed; never leaves the service.
	Password []byte `json:"-"`
}

// Input: a nil Password keeps the stored one; an empty one removes it.
type Input struct {
	SiteID       string  `json:"site_id"`
	AssetID      string  `json:"asset_id"`
	Label        string  `json:"label"`
	SourceURL    string  `json:"source_url"`
	Username     string  `json:"username"`
	Password     *string `json:"password"`
	Transport    string  `json:"transport"`
	SubSourceURL string  `json:"sub_source_url"`
	Warm         bool    `json:"warm"`
	// JitterMs: nil means DefaultJitterMs.
	JitterMs *int   `json:"jitter_ms"`
	HLS      bool   `json:"hls"`
	StillSID string `json:"still_sid"`
}

const (
	DefaultJitterMs = 500
	MaxJitterMs     = 2000
	// SubSuffix ends the relay path of a feed's sub stream.
	SubSuffix = "/sub"
)

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{1,62}$`)

var schemes = map[string]bool{"rtsp": true, "rtsps": true, "rtmp": true, "rtmps": true, "srt": true, "http": true, "https": true}

// Check validates an id and input. Credentials go in their own fields so they are never shown with the address.
func Check(id string, in Input) error {
	if !idPattern.MatchString(id) {
		return fmt.Errorf("%w: the id must be 2 to 63 lowercase letters, digits or dashes", ErrInvalid)
	}
	if in.SiteID == "" {
		return fmt.Errorf("%w: choose the place the camera is at", ErrInvalid)
	}
	if l := strings.TrimSpace(in.Label); l == "" || len(l) > 120 {
		return fmt.Errorf("%w: the name must be 1 to 120 characters", ErrInvalid)
	}
	if err := checkSource(in.SourceURL); err != nil {
		return err
	}
	if in.SubSourceURL != "" {
		if err := checkSource(in.SubSourceURL); err != nil {
			return fmt.Errorf("sub stream: %w", err)
		}
	}
	if in.JitterMs != nil && (*in.JitterMs < 0 || *in.JitterMs > MaxJitterMs) {
		return fmt.Errorf("%w: the playback buffer must be 0 to %d ms", ErrInvalid, MaxJitterMs)
	}
	if len(in.StillSID) > 200 || strings.ContainsAny(in.StillSID, " /?#") {
		return fmt.Errorf("%w: the still stream must be an archive stream id", ErrInvalid)
	}
	switch in.Transport {
	case "", "automatic", "tcp", "udp":
	default:
		return fmt.Errorf("%w: transport must be automatic, tcp or udp", ErrInvalid)
	}
	if len(in.Username) > 120 || (in.Password != nil && len(*in.Password) > 256) {
		return fmt.Errorf("%w: user name or password too long", ErrInvalid)
	}
	return nil
}

func checkSource(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || !schemes[u.Scheme] || u.Host == "" {
		return fmt.Errorf("%w: the stream address must be rtsp://, rtsps://, rtmp://, srt:// or http(s):// with a host", ErrInvalid)
	}
	if u.User != nil {
		return fmt.Errorf("%w: put the user name and password in their own fields, not in the address", ErrInvalid)
	}
	return nil
}

// Source is SourceURL with the credentials put back in.
func (f Feed) Source(password string) string { return f.withCredentials(f.SourceURL, password) }

// SubSource is SubSourceURL with the credentials put back in.
func (f Feed) SubSource(password string) string { return f.withCredentials(f.SubSourceURL, password) }

func (f Feed) withCredentials(raw, password string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return raw
	}
	switch {
	case f.Username != "" && password != "":
		u.User = url.UserPassword(f.Username, password)
	case f.Username != "":
		u.User = url.User(f.Username)
	}
	return u.String()
}

func (f Feed) Path() string { return PathPrefix + f.ID }

// SubPath is empty for a feed without a sub stream.
func (f Feed) SubPath() string {
	if f.SubSourceURL == "" {
		return ""
	}
	return f.Path() + SubSuffix
}

// feedOfPath splits a relay path into the feed id and whether it is the sub stream.
func feedOfPath(path string) (id string, sub bool, ok bool) {
	rest, ok := strings.CutPrefix(path, PathPrefix)
	if !ok || rest == "" {
		return "", false, false
	}
	if id, isSub := strings.CutSuffix(rest, SubSuffix); isSub {
		return id, true, idPattern.MatchString(id)
	}
	return rest, false, idPattern.MatchString(rest)
}
