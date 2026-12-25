package uplink

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

type seen struct {
	encoding string
	wire     int
	body     []byte
}

func server(t *testing.T, got *seen) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		got.encoding, got.wire, got.body = r.Header.Get("Content-Encoding"), len(raw), raw
		if got.encoding == "gzip" {
			zr, err := gzip.NewReader(bytes.NewReader(raw))
			if err != nil {
				t.Errorf("not gzip: %v", err)
				return
			}
			got.body, _ = io.ReadAll(zr)
		}
		w.Write([]byte(`{"accepted":1}`))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func batch(n int) wire.Batch {
	b := wire.Batch{StationID: "ST01"}
	for i := range n {
		b.Items = append(b.Items, wire.Observation{StationID: "ST01", ChannelID: "tilt-x", Seq: uint64(i + 1),
			Time: time.Date(2026, 12, 5, 0, 0, i, 0, time.UTC), Value: 1.25, Unit: "urad"})
	}
	return b
}

func TestLargeUploadsAreCompressedAndDecodeToTheSameJSON(t *testing.T) {
	var got seen
	c := New(server(t, &got).URL, "", "ST01", "tok")
	b := batch(500)
	if _, err := c.SendBatch(context.Background(), b); err != nil {
		t.Fatal(err)
	}
	want, _ := json.Marshal(b)
	if got.encoding != "gzip" || string(got.body) != string(want) {
		t.Fatalf("encoding %q, body equal %v", got.encoding, string(got.body) == string(want))
	}
	if got.wire*4 > len(want) {
		t.Fatalf("500 readings went as %d bytes of %d: under 4x smaller", got.wire, len(want))
	}
	t.Logf("500 readings: %d bytes as JSON, %d bytes sent", len(want), got.wire)
}

func TestSmallBodiesAndThePlainSwitchSendJSONAsIs(t *testing.T) {
	var got seen
	srv := server(t, &got)
	c := New(srv.URL, srv.URL, "ST01", "tok")
	if _, err := c.Heartbeat(context.Background(), wire.Heartbeat{StationID: "ST01"}); err != nil {
		t.Fatal(err)
	}
	if got.encoding != "" {
		t.Fatalf("a small heartbeat was compressed")
	}
	c.Plain = true
	if _, err := c.SendBatch(context.Background(), batch(500)); err != nil {
		t.Fatal(err)
	}
	if got.encoding != "" || !json.Valid(got.body) {
		t.Fatalf("plain client sent %q", got.encoding)
	}
}
