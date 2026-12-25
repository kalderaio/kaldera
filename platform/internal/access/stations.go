package access

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/openkaldera/kaldera/contracts/go/resname"
	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

// StationPrincipal is the one account a station certificate logs in as.
const StationPrincipal = "kalstation"

var stationIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// StationSessions are the station side of the service. Without it the station-session endpoints answer 503.
type StationSessions struct {
	Store     SessionStore
	Device    *DeviceClient
	Headscale *Headscale
	// BaseDomain is the private network's DNS domain; the known_hosts line names the station under it too.
	BaseDomain string
	// MaxSession, when set, cuts every session to at most this long. Development and tests only.
	MaxSession time.Duration
}

func StationTarget(station string) string { return "station:" + station }

var hostnameRe = regexp.MustCompile(`[^a-z0-9-]+`)

func StationHostname(station string) string {
	return "station-" + strings.Trim(hostnameRe.ReplaceAllString(strings.ToLower(station), "-"), "-")
}

func (s *Service) stationRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /v1/access/station-sessions", s.createSession)
	mux.HandleFunc("GET /v1/access/station-sessions", s.listSessions)
	mux.HandleFunc("POST /v1/access/station-sessions/{id}/join", s.joinSession)
	mux.HandleFunc("POST /v1/access/station-sessions/{id}/end", s.endSessionHandler)
}

func (s *Service) stationsReady(w http.ResponseWriter) bool {
	if s.Stations == nil {
		http.Error(w, "station remote access is not configured on this platform", http.StatusServiceUnavailable)
		return false
	}
	return true
}

type sessionInput struct {
	Station         string `json:"station"`
	PublicKey       string `json:"public_key"`
	Reason          string `json:"reason"`
	DurationMinutes int    `json:"duration_minutes"`
}

type sessionOutput struct {
	Session        Session   `json:"session"`
	Grant          Grant     `json:"grant"`
	Certificate    string    `json:"certificate"`
	KnownHostsLine string    `json:"known_hosts_line"`
	SSHCommand     string    `json:"ssh_command"`
	Login          string    `json:"login"`
	Hostname       string    `json:"hostname"`
	ExpiresAt      time.Time `json:"expires_at"`
}

// knownHostsLine pins the host key the station reported with its device credentials; "" when it reported none.
func (st *StationSessions) knownHostsLine(hostname string, rs *wire.RemoteAccessStatus) string {
	if rs == nil || rs.HostKey == "" {
		return ""
	}
	k, _, _, rest, err := ssh.ParseAuthorizedKey([]byte(rs.HostKey))
	if err != nil || len(strings.TrimSpace(string(rest))) > 0 {
		return ""
	}
	if _, isCert := k.(*ssh.Certificate); isCert {
		return ""
	}
	names := hostname
	if st.BaseDomain != "" {
		names += "," + hostname + "." + st.BaseDomain
	}
	return names + " " + strings.TrimSpace(string(ssh.MarshalAuthorizedKey(k)))
}

func (s *Service) createSession(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.person(w, tok) || !s.stationsReady(w) {
		return
	}
	st := s.Stations
	var in sessionInput
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&in); err != nil {
		http.Error(w, "invalid JSON body", http.StatusBadRequest)
		return
	}
	var err error
	if !stationIDRe.MatchString(in.Station) {
		err = invalid("station is required")
	}
	pub, fingerprint, kerr := ParsePublicKey(in.PublicKey)
	if err == nil {
		err = kerr
	}
	if err == nil {
		in.Reason, err = CheckReason(in.Reason)
	}
	if err == nil {
		in.DurationMinutes, err = CheckStationMinutes(in.DurationMinutes)
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if !s.permit(w, r, tok, "access.stationSessions.create", stationName(in.Station)) || !auth.RequireRecentMFA(w, tok) {
		return
	}
	ctx := r.Context()
	status, found, err := st.Device.Station(ctx, in.Station)
	if err != nil {
		slog.Error("access: device service unavailable", "station", in.Station, "err", err)
		http.Error(w, "the device service could not be reached; try again shortly", http.StatusBadGateway)
		return
	}
	if !found {
		http.Error(w, "no such station", http.StatusNotFound)
		return
	}
	now := s.now()
	yes := true
	if active, err := st.Store.ListSessions(ctx, SessionFilter{Station: in.Station, Active: &yes, Limit: 1}, now); err != nil {
		http.Error(w, "sessions unavailable", http.StatusServiceUnavailable)
		return
	} else if len(active) > 0 {
		http.Error(w, fmt.Sprintf("the station already has an active session (%s); end it first", active[0].ID), http.StatusConflict)
		return
	}

	length := time.Duration(in.DurationMinutes) * time.Minute
	if st.MaxSession > 0 && length > st.MaxSession {
		length = st.MaxSession
	}
	grantID := newID()
	keyID := tok.Subject + " " + grantID
	signed, err := s.Bao.SignStation(ctx, SignRequest{
		PublicKey:       strings.TrimSpace(string(ssh.MarshalAuthorizedKey(pub))),
		ValidPrincipals: StationPrincipal,
		TTL:             fmt.Sprintf("%ds", int(length/time.Second)),
		CertType:        "user",
		KeyID:           keyID,
		Extensions:      Extensions,
	})
	if err != nil {
		slog.Error("access: station certificate not signed", "grant", grantID, "subject", tok.Subject, "err", err)
		http.Error(w, "OpenBao did not sign the certificate; try again shortly", http.StatusBadGateway)
		return
	}
	cert, err := checkCert(signed, pub, keyID, StationPrincipal, MaxStationMinutes*time.Minute, now)
	if err != nil {
		slog.Error("access: OpenBao returned an unexpected certificate; not issued", "grant", grantID, "err", err)
		http.Error(w, "the signed certificate did not match the request; it was not issued", http.StatusBadGateway)
		return
	}
	until := time.Unix(int64(cert.ValidBefore), 0).UTC()
	if limit := now.Add(length).Truncate(time.Second); until.After(limit) {
		until = limit
	}
	g := Grant{
		ID: grantID, Subject: tok.Subject, Target: StationTarget(in.Station), Reason: in.Reason, Fingerprint: fingerprint,
		Serial: fmt.Sprintf("%016x", cert.Serial), KeyID: keyID, Principal: StationPrincipal,
		IssuedAt: now, ExpiresAt: time.Unix(int64(cert.ValidBefore), 0).UTC(),
	}
	if err := s.Store.Create(ctx, g); err != nil {
		slog.Error("access: grant not recorded; certificate withheld", "grant", grantID, "serial", g.Serial, "err", err)
		http.Error(w, "the grant could not be recorded, so the certificate was not issued", http.StatusInternalServerError)
		return
	}
	hostname := StationHostname(in.Station)
	ss := Session{ID: newSessionID(), Station: in.Station, GrantID: g.ID, Subject: tok.Subject, Reason: in.Reason,
		Hostname: hostname, CreatedAt: now, Until: until, JoinKeyIDs: []string{}}
	if err := st.Store.CreateSession(ctx, ss, now); err != nil {
		s.revokeQuietly(ctx, g.ID, tok.Subject, tok.Actor)
		if errors.Is(err, ErrActiveSession) {
			http.Error(w, "the station already has an active session; end it first", http.StatusConflict)
			return
		}
		slog.Error("access: session not recorded", "station", in.Station, "err", err)
		http.Error(w, "the session could not be recorded", http.StatusInternalServerError)
		return
	}
	if err := st.Device.SetRemoteAccess(ctx, in.Station, &wire.RemoteAccessRequest{SessionID: ss.ID, Until: until}); err != nil {
		slog.Error("access: the station's desired state was not set; session ended", "session", ss.ID, "err", err)
		s.endSession(context.WithoutCancel(ctx), ss.ID, "access-service", "")
		http.Error(w, "the request could not be passed to the station; nothing was opened", http.StatusBadGateway)
		return
	}
	slog.Info("access: station session opened", "audit", true, "name", sessionName(ss.ID), "grant", grantName(g.ID),
		"principal", tok.Principal, "station", in.Station, "reason", g.Reason, "fingerprint", g.Fingerprint, "serial", g.Serial, "until", until)
	known := st.knownHostsLine(hostname, status.RemoteAccess)
	writeJSON(w, http.StatusCreated, sessionOutput{
		Session:        ss.withState(now),
		Grant:          g,
		Certificate:    signed,
		KnownHostsLine: known,
		SSHCommand:     fmt.Sprintf("ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub %s@%s", StationPrincipal, hostname),
		Login:          StationPrincipal,
		Hostname:       hostname,
		ExpiresAt:      until,
	})
}

func newSessionID() string { return "ss-" + strings.TrimPrefix(newID(), "ag-") }

// listSessions lists one station's sessions to those who may open them, and every station's to the platform's owners.
func (s *Service) listSessions(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok {
		return
	}
	q := r.URL.Query()
	perm, res := "access.grants.list", resname.Platform
	if st := q.Get("station"); st != "" {
		perm, res = "access.stationSessions.list", stationName(st)
	}
	if !s.permit(w, r, tok, perm, res) || !s.stationsReady(w) {
		return
	}
	f := SessionFilter{Station: q.Get("station"), Limit: 200}
	if v := q.Get("active"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			http.Error(w, "active must be true or false", http.StatusBadRequest)
			return
		}
		f.Active = &b
	}
	now := s.now()
	ss, err := s.Stations.Store.ListSessions(r.Context(), f, now)
	if err != nil {
		slog.Error("access: list sessions", "err", err)
		http.Error(w, "sessions unavailable", http.StatusServiceUnavailable)
		return
	}
	for i := range ss {
		ss[i] = ss[i].withState(now)
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": ss})
}

func (s *Service) joinSession(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.stationsReady(w) {
		return
	}
	st := s.Stations
	ctx := r.Context()
	ss, err := st.Store.GetSession(ctx, r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "sessions unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "access.stationSessions.join", stationName(ss.Station)) {
		return
	}
	now := s.now()
	if !ss.Active(now) {
		http.Error(w, "the session has ended or expired", http.StatusConflict)
		return
	}
	key, err := st.Headscale.CreateJoinKey(ctx, ss.Until)
	if err != nil {
		slog.Error("access: join key not minted", "session", ss.ID, "station", ss.Station, "err", err)
		http.Error(w, "the private network could not issue a key; try again shortly", http.StatusBadGateway)
		return
	}
	if ss, err = st.Store.AddJoinKey(ctx, ss.ID, key.ID, now); err != nil {
		if xerr := st.Headscale.ExpireKey(context.WithoutCancel(ctx), key.ID); xerr != nil {
			slog.Warn("access: expire an unrecorded join key", "session", ss.ID, "key_id", key.ID, "err", xerr)
		}
		if errors.Is(err, ErrSessionOver) {
			http.Error(w, "the session has ended or expired", http.StatusConflict)
			return
		}
		slog.Error("access: join not recorded; key withheld", "session", ss.ID, "err", err)
		http.Error(w, "the join could not be recorded", http.StatusServiceUnavailable)
		return
	}
	slog.Info("access: station joining", "audit", true, "name", sessionName(ss.ID), "station", ss.Station, "key_id", key.ID,
		"join", ss.Joins, "until", ss.Until)
	writeJSON(w, http.StatusOK, wire.RemoteAccessJoin{AuthKey: key.Key, LoginServer: st.Headscale.loginServer(),
		Hostname: ss.Hostname, Until: ss.Until})
}

func (s *Service) endSessionHandler(w http.ResponseWriter, r *http.Request) {
	tok, ok := s.Auth.Require(w, r, authenticated)
	if !ok || !s.stationsReady(w) {
		return
	}
	ctx := r.Context()
	ss, err := s.Stations.Store.GetSession(ctx, r.PathValue("id"))
	if errors.Is(err, ErrNotFound) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, "sessions unavailable", http.StatusServiceUnavailable)
		return
	}
	if !s.permit(w, r, tok, "access.stationSessions.create", stationName(ss.Station)) {
		return
	}
	now := s.now()
	if ss.EndedAt == nil && !now.Before(ss.Until) {
		http.Error(w, "the session has already expired", http.StatusConflict)
		return
	}
	if ss, err = s.endSession(context.WithoutCancel(ctx), ss.ID, tok.Subject, tok.Actor); err != nil {
		slog.Error("access: end session", "session", ss.ID, "err", err)
		http.Error(w, "the session could not be ended", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": ss.withState(s.now())})
}

// endSession records the end, revokes the certificate and cleans up; a cleanup that fails is retried by Sweep. via is
// the service that acted for by, if any.
func (s *Service) endSession(ctx context.Context, id, by, via string) (Session, error) {
	st := s.Stations
	prev, err := st.Store.GetSession(ctx, id)
	if err != nil {
		return prev, err
	}
	ss, err := st.Store.EndSession(ctx, id, by, s.now())
	if err != nil {
		return ss, err
	}
	s.revokeQuietly(ctx, ss.GrantID, by, via)
	if prev.EndedAt == nil {
		slog.Info("access: station session ended", append([]any{"audit", true, "name", sessionName(ss.ID), "station", ss.Station}, auth.AuditWho(by, via)...)...)
	}
	if ss.CleanedAt == nil {
		if err := s.cleanup(ctx, ss); err != nil {
			slog.Warn("access: session cleanup failed; retried", "session", ss.ID, "err", err)
		} else if ss, err = st.Store.GetSession(ctx, id); err != nil {
			return ss, err
		}
	}
	return ss, nil
}

func (s *Service) revokeQuietly(ctx context.Context, grantID, by, via string) {
	if g, err := s.Store.Get(ctx, grantID); err == nil && g.RevokedAt != nil {
		return
	}
	g, err := s.Store.Revoke(ctx, grantID, by, s.now())
	if err != nil {
		slog.Error("access: revoke", "grant", grantID, "err", err)
		return
	}
	s.krlMu.Lock()
	s.krl = nil
	s.krlMu.Unlock()
	slog.Info("access: grant revoked", append([]any{"audit", true, "name", grantName(g.ID), "subject", g.Subject,
		"target", auditTarget(g.Target), "serial", g.Serial}, auth.AuditWho(by, via)...)...)
}

// cleanup clears the station's desired state when it still names the session and removes the session's nodes and
// keys from Headscale.
func (s *Service) cleanup(ctx context.Context, ss Session) error {
	st := s.Stations
	status, found, err := st.Device.Station(ctx, ss.Station)
	if err != nil {
		return err
	}
	if found && status.DesiredRemoteAccess != nil && status.DesiredRemoteAccess.SessionID == ss.ID {
		if err := st.Device.SetRemoteAccess(ctx, ss.Station, nil); err != nil {
			return err
		}
	}
	removed, err := st.Headscale.DeleteNodesJoinedWith(ctx, ss.JoinKeyIDs)
	if err != nil {
		return err
	}
	for _, k := range ss.JoinKeyIDs {
		if err := st.Headscale.ExpireKey(ctx, k); err != nil {
			slog.Debug("access: expire join key", "session", ss.ID, "key_id", k, "err", err)
		}
	}
	if err := st.Store.MarkCleaned(ctx, ss.ID, s.now()); err != nil {
		return err
	}
	slog.Info("access: station session cleaned up", "session", ss.ID, "station", ss.Station, "nodes_removed", removed,
		"expired", ss.EndedAt == nil)
	return nil
}

// Sweep cleans up the sessions that ended or expired.
func (s *Service) Sweep(ctx context.Context) {
	if s.Stations == nil {
		return
	}
	ss, err := s.Stations.Store.Uncleaned(ctx, s.now())
	if err != nil {
		slog.Warn("access: sweep sessions", "err", err)
		return
	}
	for _, x := range ss {
		if err := s.cleanup(ctx, x); err != nil {
			slog.Warn("access: session cleanup failed; retried", "session", x.ID, "err", err)
		}
	}
}

// RunSweeper sweeps every interval until ctx ends.
func (s *Service) RunSweeper(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.Sweep(ctx)
		}
	}
}

// endSessionOfGrant ends the station session a revoked grant belongs to.
func (s *Service) endSessionOfGrant(ctx context.Context, g Grant, by, via string) {
	station, ok := strings.CutPrefix(g.Target, "station:")
	if !ok || s.Stations == nil {
		return
	}
	ss, err := s.Stations.Store.ListSessions(ctx, SessionFilter{Station: station}, s.now())
	if err != nil {
		slog.Error("access: find the revoked grant's session", "grant", g.ID, "err", err)
		return
	}
	for _, x := range ss {
		if x.GrantID == g.ID && x.Active(s.now()) {
			if _, err := s.endSession(ctx, x.ID, by, via); err != nil {
				slog.Error("access: end the revoked grant's session", "session", x.ID, "err", err)
			}
		}
	}
}
