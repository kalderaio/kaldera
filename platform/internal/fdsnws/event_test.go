package fdsnws

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
)

func TestEventProxy(t *testing.T) {
	events := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, r.URL.Path+"?"+r.URL.RawQuery+" "+r.Header.Get("Authorization"))
	}))
	defer events.Close()
	u, _ := url.Parse(events.URL)
	mux := http.NewServeMux()
	mux.Handle("/fdsnws/event/1/", EventProxy(u))
	srv := httptest.NewServer(mux)
	defer srv.Close()
	req, _ := http.NewRequest("GET", srv.URL+"/fdsnws/event/1/query?minmag=2", nil)
	req.Header.Set("Authorization", "Bearer x")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if string(b) != "/fdsnws/event/1/query?minmag=2 Bearer x" {
		t.Fatalf("%q", b)
	}
	resp, _ = http.Post(srv.URL+"/fdsnws/event/1/query", "text/plain", nil)
	if resp.StatusCode != 405 {
		t.Fatalf("POST: %d", resp.StatusCode)
	}
	events.Close()
	resp, _ = http.Get(srv.URL + "/fdsnws/event/1/version")
	if resp.StatusCode != 503 {
		t.Fatalf("down: %d", resp.StatusCode)
	}
}
