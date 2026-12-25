// Package wire holds the JSON wire types shared by edge agents and platform services. They mirror
// contracts/proto/kaldera/v1 with the same field names, so the JSON form stays valid if generated code replaces it.
package wire

import "time"

// Observation is one measured value from one channel of one station.
// (station_id, channel_id, seq) identifies it. Seq is per channel and strictly increasing,
// so a missing seq is a real gap and a repeated seq is a duplicate delivery.
type Observation struct {
	StationID string    `json:"station_id"`
	ChannelID string    `json:"channel_id"`
	Seq       uint64    `json:"seq"`
	Time      time.Time `json:"time"`
	Value     float64   `json:"value"`
	Unit      string    `json:"unit"`
	Quality   uint32    `json:"quality"`
}

// Batch is what an edge agent uploads. Items may repeat after a retry; the store deduplicates.
type Batch struct {
	StationID string        `json:"station_id"`
	BatchID   string        `json:"batch_id"`
	Items     []Observation `json:"items"`
}

// BatchResult is the ingest response to a Batch.
type BatchResult struct {
	Accepted int `json:"accepted"`
	Rejected int `json:"rejected"`
}

// Heartbeat is sent by an agent so the platform can see link state and backlog.
type Heartbeat struct {
	StationID    string    `json:"station_id"`
	SentAt       time.Time `json:"sent_at"`
	PendingBytes int64     `json:"pending_bytes"`
	AgentVersion string    `json:"agent_version"`
	// Components are the station's drivers and the programs that report through the agent's local API.
	Components []ComponentHealth `json:"components,omitempty"`
	// Platform is the build platform the agent runs on (os-arch, e.g. linux-arm64); the fleet service picks builds by it.
	Platform string `json:"platform,omitempty"`
	// Flavor is which agent this is: "standard", or the name of a custom agent with its own drivers compiled in.
	// Only builds of the same flavor are offered to the station.
	Flavor       string              `json:"flavor,omitempty"`
	Update       *UpdateStatus       `json:"update,omitempty"`
	Programs     []ProgramStatus     `json:"programs,omitempty"`
	RemoteAccess *RemoteAccessStatus `json:"remote_access,omitempty"`
	// Recordings index what the station's camera buffers hold; Clips is where it is with each clip request.
	Recordings []RecordingIndex `json:"recordings,omitempty"`
	Clips      []ClipStatus     `json:"clips,omitempty"`
}

// RecordingIndex is what one camera's rolling buffer at the station holds. Spans are the covered time ranges, oldest
// first, merged across files and capped at MaxRecordingSpans (the oldest gaps are dropped first).
type RecordingIndex struct {
	SID string `json:"sid"`
	// Source: "agent" when the agent records the camera itself, "nvr" when it indexes a recorder's folder.
	Source string     `json:"source"`
	Oldest time.Time  `json:"oldest,omitzero"`
	Newest time.Time  `json:"newest,omitzero"`
	Files  int        `json:"files"`
	Bytes  int64      `json:"bytes"`
	Spans  []TimeSpan `json:"spans,omitempty"`
	State  string     `json:"state"` // recording, idle (an NVR folder), failed
	Detail string     `json:"detail,omitempty"`
}

// MaxRecordingSpans bounds a RecordingIndex in a heartbeat.
const MaxRecordingSpans = 50

type TimeSpan struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

// ClipRequest asks a station to upload what its buffer holds of one camera between From and To. A request stays in
// the desired state until the platform sees it finished.
type ClipRequest struct {
	ID   string    `json:"id"`
	SID  string    `json:"sid"`
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

// ClipStatus: State waiting (the window has not ended or is still being written), uploading, done, partial (the
// buffer held only part of the window), missing (the buffer holds none of it), failed. StateReason is one of the
// ClipReason codes, which consoles translate; Detail is free text for engineers.
type ClipStatus struct {
	ID          string `json:"id"`
	State       string `json:"state"`
	StateReason string `json:"state_reason,omitempty"`
	Files       int    `json:"files"`
	Sent        int    `json:"sent"`
	Bytes       int64  `json:"bytes"`
	Detail      string `json:"detail,omitempty"`
}

const (
	ClipReasonNoRecording      = "no_recording"      // failed: the station records no buffer for this stream
	ClipReasonBadWindow        = "bad_window"        // failed: the window ends before it starts
	ClipReasonUploadRejected   = "upload_rejected"   // failed: the platform refused a file
	ClipReasonFolderUnreadable = "folder_unreadable" // waiting: the recording folder cannot be read
	ClipReasonUploadRetrying   = "upload_retrying"   // uploading: the last upload failed and is retried
	ClipReasonAgedOut          = "aged_out"          // missing: the window is older than the buffer
	ClipReasonNotRecorded      = "not_recorded"      // missing: the buffer has a gap over the window
	ClipReasonPartCovered      = "part_covered"      // partial
)

// RemoteAccessStatus is where the station is with remote access. State: off, joining, connected (until Until),
// failed (Detail says why; retried until Until), refused (remote access is off on the station).
type RemoteAccessStatus struct {
	State     string    `json:"state"`
	SessionID string    `json:"session_id,omitempty"`
	Until     time.Time `json:"until,omitzero"`
	Detail    string    `json:"detail,omitempty"`
	// HostKey is the station's SSH host public key, reported while remote access is on, so engineers can pin it.
	HostKey string `json:"host_key,omitempty"`
}

// ProgramStatus is how a supervised program is doing.
type ProgramStatus struct {
	Name    string `json:"name"`
	Version string `json:"version"` // the version running, or last run
	Target  string `json:"target"`  // the version the desired state names
	// Run: running, backoff (exited, restarting after a delay), stopped, absent (not installed yet).
	Run string `json:"run"`
	// Update for Target, as for the agent: downloading, trial, confirmed, rolled_back, refused, failed; empty when
	// Target is installed and confirmed long ago.
	Update   string    `json:"update,omitempty"`
	Restarts int       `json:"restarts"`
	Detail   string    `json:"detail,omitempty"`
	Since    time.Time `json:"since"`
}

// UpdateStatus is where the station is with the agent build its desired state names.
type UpdateStatus struct {
	Target string `json:"target"` // the version being installed or last installed
	// State: downloading, trial (running the new build, not yet confirmed), confirmed, rolled_back (the new build
	// failed and the previous one runs again), refused (the build did not verify or does not fit), failed.
	State  string    `json:"state"`
	Detail string    `json:"detail,omitempty"`
	Since  time.Time `json:"since"`
}

type ComponentHealth struct {
	Name     string    `json:"name"`
	OK       bool      `json:"ok"`
	Detail   string    `json:"detail,omitempty"`
	Reported time.Time `json:"reported"`
}

// Channel describes one measured channel in the desired state.
type Channel struct {
	ID   string `json:"id"`
	Unit string `json:"unit"`
}

// DesiredState is the configuration the cloud asks a station to run.
type DesiredState struct {
	// Name is the full resource name, in the device service's responses.
	Name             string    `json:"name,omitempty"`
	StationID        string    `json:"station_id"`
	Version          int64     `json:"version"`
	SampleIntervalMS int       `json:"sample_interval_ms"`
	Channels         []Channel `json:"channels"`
	// Agent is the agent build the station should run; nil keeps what it runs. Set by the fleet service.
	Agent *AgentRelease `json:"agent,omitempty"`
	// Programs are the programs the agent runs and supervises beside itself; one not listed is stopped.
	Programs []ProgramSpec `json:"programs,omitempty"`
	// Logs asks for the station's full logs until a time; without it the station sends only warnings and errors.
	Logs *LogRequest `json:"logs,omitempty"`
	// RemoteAccess asks the station to join the private network for one session until Until; nil ends it.
	RemoteAccess *RemoteAccessRequest `json:"remote_access,omitempty"`
	// Clips are the camera clips the station should upload from its recording buffers; set by the live service.
	Clips []ClipRequest `json:"clips,omitempty"`
}

// RemoteAccessRequest names a remote access session. It carries no secret: the station fetches its one-time join
// key from the access service with its own device token.
type RemoteAccessRequest struct {
	SessionID string    `json:"session_id"`
	Until     time.Time `json:"until"`
}

// RemoteAccessJoin is the access service's answer to a station joining a session. AuthKey is single-use and
// expires at Until.
type RemoteAccessJoin struct {
	AuthKey     string    `json:"auth_key"`
	LoginServer string    `json:"login_server"`
	Hostname    string    `json:"hostname"`
	Until       time.Time `json:"until"`
}

// LogRequest asks a station for its logs at Level ("info" or "debug") and above until Until, on the station's clock.
type LogRequest struct {
	Level string    `json:"level"`
	Until time.Time `json:"until"`
}

// HeartbeatResponse lets a station notice a new desired state without waiting for its next poll.
type HeartbeatResponse struct {
	DesiredVersion int64 `json:"desired_version"`
}

// LogPush is a batch of one station's log lines.
type LogPush struct {
	StationID string    `json:"station_id"`
	Lines     []LogLine `json:"lines"`
}

// LogLine is one line as the station wrote it. Service is "agent" or "program:<name>"; Level is debug, info, warn,
// error or unknown.
type LogLine struct {
	Time    time.Time `json:"time"`
	Service string    `json:"service"`
	Level   string    `json:"level"`
	Line    string    `json:"line"`
}

// ProgramSpec is one program a station runs: which signed release, and its station-specific configuration.
type ProgramSpec struct {
	Name    string          `json:"name"`
	Release *ProgramRelease `json:"release"`
	// Config reaches the program only as environment variables KALDERA_CONFIG_<KEY>; the agent never executes it.
	Config map[string]string `json:"config,omitempty"`
}

// ProgramRelease is one signed program bundle (.tar.gz with its manifest) for one platform, or "any" for
// interpreted programs. The station verifies Signature over release.ProgramMessage(Name, Version, Platform, SHA256).
type ProgramRelease struct {
	Name      string `json:"name"`
	Version   string `json:"version"`
	Platform  string `json:"platform"`
	SHA256    string `json:"sha256"`
	Size      int64  `json:"size"`
	Signature string `json:"signature"`
	URL       string `json:"url"`
}

// AgentRelease is one signed agent build for one flavor and platform. The station verifies Signature over
// release.Message(Flavor, Version, Platform, SHA256) with its own trusted keys before running it.
type AgentRelease struct {
	Flavor    string `json:"flavor"`
	Version   string `json:"version"`
	Platform  string `json:"platform"` // os-arch, e.g. linux-arm64, linux-armv7
	SHA256    string `json:"sha256"`
	Size      int64  `json:"size"`
	Signature string `json:"signature"`
	// URL is the path on the fleet service the station downloads from with its own token.
	URL string `json:"url"`
}
