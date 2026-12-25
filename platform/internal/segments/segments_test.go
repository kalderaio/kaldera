package segments

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"strings"
	"testing"
	"time"
)

func TestReceive(t *testing.T) {
	ctx := context.Background()
	st := DirStore{Dir: t.TempDir()}
	body := []byte("     3.04           OBSERVATION DATA    M                   RINEX VERSION / TYPE\n")
	sum := sha256.Sum256(body)
	sha := hex.EncodeToString(sum[:])
	start := time.Date(2026, 11, 28, 1, 0, 0, 0, time.UTC)

	r, err := Receive(ctx, st, "FDSN:XX_ST01_GN_R_N_X", start, sha, "text/plain", bytes.NewReader(body))
	if err != nil || !r.New || r.Size != int64(len(body)) || r.Key != "segments/XX_ST01_GN_R_N_X/2026/332/"+sha {
		t.Fatalf("%+v %v", r, err)
	}
	// The same content again is not stored twice.
	if r, err = Receive(ctx, st, "FDSN:XX_ST01_GN_R_N_X", start, "", "text/plain", bytes.NewReader(body)); err != nil || r.New {
		t.Fatalf("second: %+v %v", r, err)
	}
	rc, err := st.Open(ctx, r.Key)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(got, body) {
		t.Fatal("stored bytes differ")
	}
	// A damaged upload is refused and nothing is stored.
	if _, err := Receive(ctx, st, "FDSN:XX_ST01_GN_R_N_X", start, sha, "", strings.NewReader("truncated")); err == nil {
		t.Fatal("hash mismatch accepted")
	}
	if _, err := Receive(ctx, st, "FDSN:XX_ST01_GN_R_N_X", start, "", "", strings.NewReader("")); err == nil {
		t.Fatal("empty file accepted")
	}
	if _, err := st.Open(ctx, "segments/none"); err != ErrNotFound {
		t.Fatalf("missing: %v", err)
	}
}
