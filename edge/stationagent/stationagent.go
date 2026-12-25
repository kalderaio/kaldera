// Package stationagent is the station agent's program. A custom agent imports its own drivers, names its flavor
// and calls Main:
//
//	import (
//		"github.com/openkaldera/kaldera/edge/stationagent"
//		_ "example.org/station/mydriver" // calls driver.Register in init
//	)
//
//	func main() {
//		stationagent.Flavor = "acme"
//		stationagent.Main()
//	}
//
// Configuration comes from environment variables:
//
//	STATION_ID     required, e.g. ST01
//	DEVICE_TOKEN   required, bearer token for this station
//	INGEST_URL     default http://localhost:8081
//	DEVICE_URL     default http://localhost:8084
//	DATA_DIR       default ./.state/<STATION_ID>
//	TICK_MS        default 1000 (overridden by desired state)
//	BATCH_MAX      default 500 records per upload
//	AGENT_UPLINK_GZIP  off sends uploads uncompressed, for a platform that does not yet accept gzip bodies
//	ANOMALY_EVERY  default 0 (simulator only)
//	AGENT_DRIVER         comma-separated registered drivers: sim (default), modbus, sdi12, yours; "none" for none
//	AGENT_SOCKET         local API for programs on the station (the edge SDK), default <DATA_DIR>/agent.sock;
//	                     "off" serves none
//	AGENT_SPOOL_MAX      bytes of files the local API may queue while the link is down, default 2 GiB
//	AGENT_DRIVER_CONFIG  JSON file with the driver's configuration, e.g. {"modbus": {"address": "rtu+tcp://...",
//	                     "points": [...]}} or {"sdi12": {"address": "serial:/dev/ttyUSB0", "sensors": [...]}}
//	AGENT_SEGMENTS       JSON file: [{"sid": "FDSN:XX_ST01_GN_R_N_X", "dir": "/var/lib/gnss/rinex"}]; a camera adds
//	                     "snapshot": {"url": "http://camera/snapshot.jpg", "every": 60000000000} (ns) for stills,
//	                     or "patterns": ["*.mp4"], "timing": "mtime" for its recorded clips
//	AGENT_RECORDINGS     JSON file of camera buffers the platform asks clips from: [{"sid": "...", "dir": "/rec/cam1",
//	                     "record": {"url": "rtsp://cam/stream", "username": "viewer", "password_file": "/etc/cam1.pw",
//	                     "transport": "tcp", "segment": "60s"}, "keep": "168h", "max_bytes": 0}]. Without "record" the
//	                     folder is a recorder's (NVR), indexed read only: "patterns", "timing" (name or mtime), "period"
//	AGENT_FFMPEG         ffmpeg that records the cameras, default ffmpeg
//	AGENT_VIDEO_RATE     cap on video uploads, e.g. 2Mbit, 500kbit or 1MB (per second), default 1Mbit; 0 or off for none
//	AGENT_YIELD_TO       comma-separated gateway status URLs (http://gw:9100/v1/status); video pauses while they, or
//	                     this agent, have observations waiting
//	FLEET_URL            fleet service the agent downloads new builds from; empty turns self-update off
//	AGENT_RELEASE_KEYS   file of trusted release public keys, one per line; without it every build is refused
//	AGENT_POLL           how often the desired state is read for a new build, default 5m
//	AGENT_CONFIRM_AFTER  how long a new build must run healthy before it is kept, default 10m
//	PROGRAM_CONFIRM_AFTER how long a new program release must run without exiting before it is kept, default
//	                     AGENT_CONFIRM_AFTER. Programs come from the desired state, verified with AGENT_RELEASE_KEYS
//	                     and downloaded from FLEET_URL; they get only PATH, HOME, LANG, TZ and KALDERA_* variables.
//	AGENT_LOGS_URL       logs service the station sends its warnings and errors to (and full logs while the desired
//	                     state asks); empty sends none
//	AGENT_LOG_RATE       lines a minute, default 60, in bursts of up to 200; AGENT_LOG_FULL_RATE during full logs,
//	                     default 600
//	AGENT_LOG_BUFFER     bytes of lines kept while the link is down, oldest dropped first, default 4 MiB
//	AGENT_REMOTE_ACCESS  on lets the desired state open a time-limited remote access session: the agent joins the
//	                     private network and forwards port 22 to AGENT_REMOTE_SSH_ADDR. Default off (requests are
//	                     refused and reported so)
//	AGENT_ACCESS_URL     access service the agent fetches a session's one-time join key from
//	AGENT_REMOTE_SSH_ADDR the station's SSH server, default 127.0.0.1:22
//	AGENT_REMOTE_HOST_KEY its host public key, reported so engineers can pin it, default
//	                     /etc/ssh/ssh_host_ed25519_key.pub
package stationagent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/openkaldera/kaldera/edge/internal/agent"
	"github.com/openkaldera/kaldera/edge/internal/bandwidth"
	"github.com/openkaldera/kaldera/edge/internal/logship"
	"github.com/openkaldera/kaldera/edge/internal/programs"
	"github.com/openkaldera/kaldera/edge/internal/recorder"
	"github.com/openkaldera/kaldera/edge/internal/remoteaccess"
	"github.com/openkaldera/kaldera/edge/internal/update"
	"github.com/openkaldera/kaldera/edge/internal/uplink"
	"github.com/openkaldera/kaldera/shared/release"
)

// Version is reported in heartbeats; a custom agent may set its own before calling Main.
var Version = "0.1.0"

// Flavor names which agent this is. A custom agent must set its own before calling Main: the station then installs
// only builds signed for that flavor, so an update never replaces it with an agent that lacks its drivers.
var Flavor = release.Standard

// Main runs the agent until SIGINT or SIGTERM and exits the process.
func Main() {
	stderr := slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: slog.LevelInfo})
	slog.SetDefault(slog.New(stderr))

	if err := release.CheckAgent(Flavor, Version, update.Platform()); err != nil {
		slog.Error("agent build", "err", err)
		os.Exit(2)
	}
	station := os.Getenv("STATION_ID")
	token := os.Getenv("DEVICE_TOKEN")
	if station == "" || token == "" {
		slog.Error("STATION_ID and DEVICE_TOKEN are required")
		os.Exit(2)
	}
	cfg := agent.Config{
		StationID:    station,
		Token:        token,
		IngestURL:    env("INGEST_URL", "http://localhost:8081"),
		DeviceURL:    env("DEVICE_URL", "http://localhost:8084"),
		DataDir:      env("DATA_DIR", "./.state/"+station),
		Tick:         time.Duration(envInt("TICK_MS", 1000)) * time.Millisecond,
		BatchMax:     envInt("BATCH_MAX", 500),
		DrainTimeout: 30 * time.Second,
		Version:      Version,
		Flavor:       Flavor,

		FaultCrashBeforeAck: envInt("FAULT_CRASH_BEFORE_ACK", 0),
		Drivers:             drivers(os.Getenv("AGENT_DRIVER")),
		SpoolMaxBytes:       int64(envInt("AGENT_SPOOL_MAX", 0)),
	}
	if p := os.Getenv("AGENT_DRIVER_CONFIG"); p != "" {
		b, err := os.ReadFile(p)
		if err != nil {
			slog.Error("driver configuration", "err", err)
			os.Exit(2)
		}
		var raw map[string]json.RawMessage
		if err := json.Unmarshal(b, &raw); err != nil {
			slog.Error("driver configuration", "err", err)
			os.Exit(2)
		}
		cfg.DriverConfig = map[string]string{}
		for k, v := range raw {
			cfg.DriverConfig[k] = string(v)
		}
	}

	if n := envInt("ANOMALY_EVERY", 0); n > 0 {
		if cfg.DriverConfig == nil {
			cfg.DriverConfig = map[string]string{}
		}
		cfg.DriverConfig["sim"] = fmt.Sprintf(`{"anomaly_every": %d}`, n)
	}
	switch sock := env("AGENT_SOCKET", filepath.Join(cfg.DataDir, "agent.sock")); sock {
	case "off":
	default:
		cfg.Socket = sock
	}
	if p := os.Getenv("AGENT_SEGMENTS"); p != "" {
		b, err := os.ReadFile(p)
		if err == nil {
			err = json.Unmarshal(b, &cfg.Segments)
		}
		if err != nil {
			slog.Error("segment collectors", "err", err)
			os.Exit(2)
		}
	}
	if p := os.Getenv("AGENT_RECORDINGS"); p != "" {
		recs, err := recorder.Load(p)
		if err != nil {
			slog.Error("recordings", "err", err)
			os.Exit(2)
		}
		cfg.Recordings = recs
	}
	cfg.FFmpeg = env("AGENT_FFMPEG", "ffmpeg")
	rate, err := bandwidth.ParseRate(env("AGENT_VIDEO_RATE", "1Mbit"))
	if err != nil {
		slog.Error("AGENT_VIDEO_RATE", "err", err)
		os.Exit(2)
	}
	cfg.VideoRate = rate
	for _, u := range strings.Split(os.Getenv("AGENT_YIELD_TO"), ",") {
		if u = strings.TrimSpace(u); u != "" {
			cfg.YieldTo = append(cfg.YieldTo, u)
		}
	}

	// A broken update state must not keep the station from running: it then runs without self-update.
	u, err := newUpdater(cfg)
	if err != nil {
		slog.Error("agent self-update disabled", "err", err)
	} else {
		cfg.Update = u
	}
	cfg.Poll = envDuration("AGENT_POLL", 5*time.Minute)
	if url := os.Getenv("AGENT_LOGS_URL"); url != "" {
		if s, err := newShipper(cfg, url, stderr); err != nil {
			slog.Error("log shipping disabled", "err", err)
		} else {
			cfg.Logs = s
			slog.SetDefault(slog.New(s.Handler(stderr)))
		}
	}
	if p, err := newPrograms(cfg); err != nil {
		slog.Error("program supervision disabled", "err", err)
	} else {
		cfg.Programs = p
	}

	cfg.RemoteAccess = newRemoteAccess(cfg)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	err = agent.Run(ctx, cfg)
	if cfg.Logs != nil {
		if cerr := cfg.Logs.Close(); cerr != nil {
			slog.Warn("log buffer close", "err", cerr)
		}
	}
	if errors.Is(err, update.ErrRestart) {
		stop()
		slog.Info("restarting into the new agent build", "path", u.Current())
		err = u.Handover() // returns only when no build could be executed
	}
	if err != nil && !errors.Is(err, context.Canceled) {
		slog.Error("agent stopped with error", "err", err)
		os.Exit(1)
	}
	slog.Info("agent stopped cleanly", "station", station)
}

// newUpdater settles an unfinished update before the agent runs, which may mean executing the previous build.
func newUpdater(cfg agent.Config) (*update.Updater, error) {
	keys, problem := update.LoadKeys(os.Getenv("AGENT_RELEASE_KEYS"))
	u, err := update.New(update.Options{
		DataDir:      cfg.DataDir,
		Version:      Version,
		Flavor:       Flavor,
		FleetURL:     os.Getenv("FLEET_URL"),
		Token:        cfg.Token,
		Keys:         keys,
		KeysProblem:  problem,
		ConfirmAfter: envDuration("AGENT_CONFIRM_AFTER", 10*time.Minute),
	})
	if err != nil {
		return nil, err
	}
	path, err := u.Startup()
	if err != nil {
		return nil, err
	}
	if path != "" {
		slog.Warn("agent update rolled back; executing the previous build", "path", path)
		return nil, update.Exec(path)
	}
	if !u.Enabled() {
		slog.Info("agent self-update off: FLEET_URL not configured")
		return u, nil
	}
	if problem != "" {
		slog.Warn("agent self-update refuses every build", "reason", problem)
	}
	if err := u.Bootstrap(); err != nil {
		slog.Warn("agent update: cannot install the running build", "err", err)
	}
	return u, nil
}

func newShipper(cfg agent.Config, url string, stderr slog.Handler) (*logship.Shipper, error) {
	client := uplink.New(cfg.IngestURL, cfg.DeviceURL, cfg.StationID, cfg.Token)
	client.LogsURL = url
	return logship.New(logship.Options{
		Dir:      filepath.Join(cfg.DataDir, "logbuffer"),
		Station:  cfg.StationID,
		Token:    cfg.Token,
		MaxBytes: int64(envInt("AGENT_LOG_BUFFER", 4<<20)),
		Rate:     envInt("AGENT_LOG_RATE", 60),
		FullRate: envInt("AGENT_LOG_FULL_RATE", 600),
		Burst:    200,
		Push:     client.PushLogs,
		Log:      slog.New(stderr),
	})
}

func newPrograms(cfg agent.Config) (*programs.Supervisor, error) {
	keys, problem := update.LoadKeys(os.Getenv("AGENT_RELEASE_KEYS"))
	confirm := envDuration("AGENT_CONFIRM_AFTER", 10*time.Minute)
	var lines func(string, bool, []byte)
	if cfg.Logs != nil {
		lines = cfg.Logs.Program
	}
	return programs.New(programs.Options{
		DataDir:      cfg.DataDir,
		FleetURL:     os.Getenv("FLEET_URL"),
		Token:        cfg.Token,
		Keys:         keys,
		KeysProblem:  problem,
		Station:      cfg.StationID,
		Socket:       cfg.Socket,
		ConfirmAfter: envDuration("PROGRAM_CONFIRM_AFTER", confirm),
		Lines:        lines,
	})
}

func newRemoteAccess(cfg agent.Config) *remoteaccess.Manager {
	on := false
	switch v := os.Getenv("AGENT_REMOTE_ACCESS"); v {
	case "", "off", "false", "0":
	case "on", "true", "1":
		on = true
	default:
		slog.Error("AGENT_REMOTE_ACCESS must be on or off", "value", v)
		os.Exit(2)
	}
	accessURL := os.Getenv("AGENT_ACCESS_URL")
	off := ""
	if on && accessURL == "" {
		slog.Error("remote access off: AGENT_ACCESS_URL not configured")
		on, off = false, "remote access is off on this station: AGENT_ACCESS_URL is not configured"
	}
	hostKey := ""
	if on {
		hostKey = readHostKey(env("AGENT_REMOTE_HOST_KEY", "/etc/ssh/ssh_host_ed25519_key.pub"))
	}
	client := uplink.New(cfg.IngestURL, cfg.DeviceURL, cfg.StationID, cfg.Token)
	client.AccessURL = accessURL
	return remoteaccess.New(remoteaccess.Options{
		Enabled:   on,
		OffDetail: off,
		Station:   cfg.StationID,
		Dir:       filepath.Join(cfg.DataDir, "remote-access"),
		SSHAddr:   env("AGENT_REMOTE_SSH_ADDR", "127.0.0.1:22"),
		HostKey:   hostKey,
		Join:      client.JoinRemoteAccess,
		Start:     remoteaccess.StartTsnet,
	})
}

// readHostKey returns the "<type> <base64>" of an OpenSSH public key file, or "" with a warning.
func readHostKey(path string) string {
	b, err := os.ReadFile(path)
	if err == nil && len(b) > 4096 {
		err = errors.New("too long for a public key")
	}
	if err == nil {
		if f := strings.Fields(string(b)); len(f) >= 2 && (strings.HasPrefix(f[0], "ssh-") || strings.HasPrefix(f[0], "ecdsa-")) {
			return f[0] + " " + f[1]
		}
		err = errors.New("not an OpenSSH public key")
	}
	slog.Warn("remote access: host key not reported; engineers must check it by hand", "file", path, "err", err)
	return ""
}

func envDuration(key string, def time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		slog.Error("bad duration in environment", "key", key, "value", v)
		os.Exit(2)
	}
	return d
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		slog.Error("bad integer in environment", "key", key, "value", v)
		os.Exit(2)
	}
	return n
}

func drivers(v string) []string {
	switch strings.TrimSpace(v) {
	case "":
		return nil
	case "none":
		return []string{}
	}
	var out []string
	for _, n := range strings.Split(v, ",") {
		if n = strings.TrimSpace(n); n != "" {
			out = append(out, n)
		}
	}
	return out
}
