package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/auth"
	"github.com/openkaldera/kaldera/platform/internal/authz"
	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/dataaccess"
	"github.com/openkaldera/kaldera/platform/internal/qc"
)

func testAccess(t *testing.T) *access {
	p := filepath.Join(t.TempDir(), "tokens.json")
	_ = os.WriteFile(p, []byte(`[
		{"token": "platform-viewer-01", "principal": "user:vera@x.test"},
		{"token": "station-viewer-002", "principal": "user:sam@x.test"},
		{"token": "nobody-token-00003", "principal": "user:nobody@x.test"}
	]`), 0o600)
	store, err := auth.LoadTokens(p)
	if err != nil {
		t.Fatal(err)
	}
	az := authztest.New(t,
		authz.Tuple{User: "user:vera@x.test", Relation: "viewer", Object: authz.Platform},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "volcano:v1"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST01"},
		authz.Tuple{User: "volcano:v1", Relation: "parent", Object: "station:ST02"},
		authz.Tuple{User: "station:ST01", Relation: "parent", Object: "stream:XX_ST01_00_H_H_Z"},
		authz.Tuple{User: "station:ST02", Relation: "parent", Object: "stream:XX_ST02_00_H_H_Z"},
		authz.Tuple{User: "user:sam@x.test", Relation: "viewer", Object: "station:ST01"},
	)
	return &access{az: az, lists: dataaccess.New(az), store: store}
}

func TestQCShowsOnlyReadableStationsAndStreams(t *testing.T) {
	acc := testAccess(t)
	states := []qc.StreamState{{SID: "FDSN:XX_ST01_00_H_H_Z"}, {SID: "FDSN:XX_ST02_00_H_H_Z"}, {SID: "FDSN:XX_ST09_00_H_H_Z"}}
	gps := []qc.GPSState{{Station: "XX_ST01"}, {Station: "XX_ST02"}}
	soh := []qc.SOHState{{SOHReading: qc.SOHReading{Station: "XX_ST01"}}, {SOHReading: qc.SOHReading{Station: "XX_ST02"}}}
	for _, c := range []struct {
		token                string
		streams, gps, soh    int
		status               int
		minutesST01, sohST02 int
	}{
		// A platform viewer sees every stream, even one not in the registry yet.
		{"platform-viewer-01", 3, 2, 2, 200, 200, 200},
		{"station-viewer-002", 1, 1, 1, 200, 200, 403},
		{"nobody-token-00003", 0, 0, 0, 200, 403, 403},
		{"", 0, 0, 0, 401, 401, 401},
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/v1/qc/streams", nil)
		if c.token != "" {
			r.Header.Set("Authorization", "Bearer "+c.token)
		}
		streamOK, ok := acc.readable(w, r, "qc.streams.read")
		if !ok {
			if w.Code != c.status {
				t.Errorf("%s: %d, want %d", c.token, w.Code, c.status)
			}
		} else {
			stationOK, _ := acc.readable(w, r, "qc.stations.read")
			sv, gv, hv := visibleQC(states, gps, soh, streamOK, stationOK)
			if len(sv) != c.streams || len(gv) != c.gps || len(hv) != c.soh {
				t.Errorf("%s: %d streams, %d gps, %d soh", c.token, len(sv), len(gv), len(hv))
			}
		}
		for _, one := range []struct {
			permission, id string
			want           int
		}{{"qc.streams.read", "XX_ST01_00_H_H_Z", c.minutesST01}, {"qc.stations.read", "ST02", c.sohST02}} {
			w := httptest.NewRecorder()
			if acc.may(w, r, one.permission, one.id) {
				w.WriteHeader(http.StatusOK)
			}
			if w.Code != one.want {
				t.Errorf("%s %s %s: %d, want %d", c.token, one.permission, one.id, w.Code, one.want)
			}
		}
	}
}
