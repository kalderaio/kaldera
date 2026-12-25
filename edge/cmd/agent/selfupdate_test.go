package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/edge/internal/fakeplatform"
	"github.com/openkaldera/kaldera/edge/internal/update"
	"github.com/openkaldera/kaldera/shared/release"
)

func build(t *testing.T, dir, version string) string {
	t.Helper()
	out := filepath.Join(dir, "agent")
	cmd := exec.Command("go", "build", "-o", out, "-ldflags", "-X github.com/openkaldera/kaldera/edge/stationagent.Version="+version, ".")
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build %s: %v\n%s", version, err, b)
	}
	return out
}

// TestSelfUpdateReexecs runs a 1.0.0 agent whose desired state names 2.0.0 and checks that the same process
// switches current, re-executes into 2.0.0 and confirms it. The program it supervises is stopped before the
// re-execution and started again by the new build.
func TestSelfUpdateReexecs(t *testing.T) {
	if testing.Short() {
		t.Skip("builds the agent twice")
	}
	tmp := t.TempDir()
	v1 := build(t, filepath.Join(tmp, "v1"), "1.0.0")
	v2bytes, err := os.ReadFile(build(t, filepath.Join(tmp, "v2"), "2.0.0"))
	if err != nil {
		t.Fatal(err)
	}

	privText, pubText, _ := release.GenerateKey()
	priv, _ := release.ParsePrivateKey(privText)
	keysFile := filepath.Join(tmp, "release-keys")
	os.WriteFile(keysFile, []byte(pubText+"\n"), 0o600)
	sum := sha256.Sum256(v2bytes)
	sha := hex.EncodeToString(sum[:])
	platform := update.Platform()
	rel := &wire.AgentRelease{Flavor: release.Standard, Version: "2.0.0", Platform: platform, SHA256: sha, Size: int64(len(v2bytes)),
		Signature: release.Sign(priv, release.Standard, "2.0.0", platform, sha), URL: "/v1/releases/standard/2.0.0/" + platform}

	progDir := filepath.Join(tmp, "prog")
	os.MkdirAll(progDir, 0o755)
	os.WriteFile(filepath.Join(progDir, "run.sh"), []byte("echo $$ >> ../starts\nexec sleep 1000\n"), 0o644)
	bundle, err := release.Pack(progDir, release.Manifest{Name: "probe", Version: "1.0.0", Command: []string{"sh", "run.sh"}})
	if err != nil {
		t.Fatal(err)
	}
	bsum := sha256.Sum256(bundle)
	bsha := hex.EncodeToString(bsum[:])
	prog := wire.ProgramSpec{Name: "probe", Release: &wire.ProgramRelease{Name: "probe", Version: "1.0.0", Platform: "any",
		SHA256: bsha, Size: int64(len(bundle)), Signature: release.SignProgram(priv, "probe", "1.0.0", "any", bsha),
		URL: "/v1/programs/probe/1.0.0/any"}}

	var mu sync.Mutex
	var beats []wire.Heartbeat
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/stations/ST01/desired-state", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(wire.DesiredState{StationID: "ST01", Version: 1, Agent: rel, Programs: []wire.ProgramSpec{prog}})
	})
	mux.HandleFunc("POST /v1/stations/ST01/heartbeat", func(w http.ResponseWriter, r *http.Request) {
		var hb wire.Heartbeat
		json.NewDecoder(r.Body).Decode(&hb)
		mu.Lock()
		beats = append(beats, hb)
		mu.Unlock()
	})
	mux.HandleFunc("GET "+rel.URL, func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("X-Content-SHA256", sha)
		w.Write(v2bytes)
	})
	mux.HandleFunc("GET "+prog.Release.URL, func(w http.ResponseWriter, r *http.Request) {
		w.Write(bundle)
	})
	srv := httptest.NewServer(fakeplatform.Gunzip(mux))
	defer srv.Close()

	data := filepath.Join(tmp, "data")
	cmd := exec.Command(v1)
	cmd.Env = append(os.Environ(), "STATION_ID=ST01", "DEVICE_TOKEN=tok", "INGEST_URL="+srv.URL, "DEVICE_URL="+srv.URL,
		"FLEET_URL="+srv.URL, "DATA_DIR="+data, "AGENT_DRIVER=none", "AGENT_SOCKET=off",
		"AGENT_RELEASE_KEYS="+keysFile, "AGENT_POLL=1s", "AGENT_CONFIRM_AFTER=1s")
	logFile, _ := os.Create(filepath.Join(tmp, "agent.log"))
	cmd.Stdout, cmd.Stderr = logFile, logFile
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	defer func() {
		cmd.Process.Signal(syscall.SIGTERM)
		select {
		case <-exited:
		case <-time.After(45 * time.Second):
			cmd.Process.Kill()
		}
		if t.Failed() {
			b, _ := os.ReadFile(logFile.Name())
			t.Logf("agent log:\n%s", b)
		}
	}()

	var rec update.Record
	deadline := time.Now().Add(60 * time.Second)
	for {
		select {
		case err := <-exited:
			t.Fatalf("agent exited: %v", err)
		default:
		}
		b, _ := os.ReadFile(filepath.Join(data, "update.json"))
		rec = update.Record{}
		json.Unmarshal(b, &rec)
		if rec.State == update.StateConfirmed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("not confirmed; update.json %+v", rec)
		}
		time.Sleep(100 * time.Millisecond)
	}

	if rec.From != "1.0.0" || rec.To != "2.0.0" || rec.Attempts != 1 {
		t.Fatalf("update.json %+v", rec)
	}
	cur, _ := os.Readlink(filepath.Join(data, "current"))
	if cur != filepath.Join(data, "releases", "2.0.0", "agent") {
		t.Fatalf("current -> %q", cur)
	}
	mu.Lock()
	defer mu.Unlock()
	seen := map[string]bool{}
	for _, hb := range beats {
		seen[hb.AgentVersion] = true
		if hb.Platform != platform {
			t.Fatalf("heartbeat platform %q, want %q", hb.Platform, platform)
		}
	}
	if !seen["1.0.0"] || !seen["2.0.0"] {
		t.Fatalf("heartbeats from versions %v, want 1.0.0 then 2.0.0", seen)
	}
	if last := beats[len(beats)-1]; last.AgentVersion != "2.0.0" || last.Update == nil || last.Update.Target != "2.0.0" {
		t.Fatalf("last heartbeat %+v", last)
	}
	mu.Unlock()

	// The program ran under both builds, one process at a time, and stops with the agent.
	starts := filepath.Join(data, "programs", "probe", "starts")
	var pids []int
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		b, _ := os.ReadFile(starts)
		pids = nil
		for _, f := range strings.Fields(string(b)) {
			n, _ := strconv.Atoi(f)
			pids = append(pids, n)
		}
		mu.Lock()
		var ps []wire.ProgramStatus
		if len(beats) > 0 {
			ps = beats[len(beats)-1].Programs
		}
		mu.Unlock()
		if len(pids) >= 2 && len(ps) == 1 && ps[0].Run == "running" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("program starts %v, last status %+v", pids, ps)
		}
	}
	for _, pid := range pids[:len(pids)-1] {
		if syscall.Kill(pid, 0) == nil {
			t.Fatalf("program process %d of the previous build still runs", pid)
		}
	}
	cmd.Process.Signal(syscall.SIGTERM)
	select {
	case err := <-exited:
		exited <- err // for the deferred stop
	case <-time.After(45 * time.Second):
		t.Fatal("agent did not stop")
	}
	if last := pids[len(pids)-1]; syscall.Kill(last, 0) == nil {
		t.Fatalf("program process %d outlived the agent", last)
	}
	mu.Lock()
}
