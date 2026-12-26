package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

func TestTheServersOwnErrorsHaveTheSharedShape(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/things/{id}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("id") == "gone" {
			apierr.Write(w, apierr.NotFound, "thing not found")
			return
		}
		panic("a bug")
	})
	h := Middleware("test", mux)
	for name, c := range map[string]struct {
		method, path, encoding string
		status                 int
		code                   string
	}{
		"unknown address": {"GET", "/v1/nothing", "", 404, "route_not_found"},
		"wrong method":    {"DELETE", "/v1/things/a", "", 405, "method_not_allowed"},
		"a rule's own":    {"GET", "/v1/things/gone", "", 404, "not_found"},
		"a bug":           {"GET", "/v1/things/a", "", 500, "internal"},
		"encoding":        {"GET", "/v1/things/a", "br", 415, "unsupported_encoding"},
		"broken gzip":     {"GET", "/v1/things/a", "gzip", 400, "invalid_body"},
	} {
		r := httptest.NewRequest(c.method, c.path, strings.NewReader("x"))
		r.Header.Set("X-Request-Id", "req-12345678")
		if c.encoding != "" {
			r.Header.Set("Content-Encoding", c.encoding)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var got apierr.Reply
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != c.status || got.Code != c.code || got.RequestID != "req-12345678" ||
			got.Error == "" || w.Header().Get("Content-Type") != "application/json" {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
		if strings.Contains(w.Body.String(), "a bug") {
			t.Errorf("%s: the reply tells the cause", name)
		}
		if c.status == 405 && w.Header().Get("Allow") == "" {
			t.Error("no Allow header")
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/v1//things/gone", nil))
	if w.Code < 300 || w.Code > 399 || w.Header().Get("Location") != "/v1/things/gone" {
		t.Errorf("redirect: %d %v", w.Code, w.Header())
	}
}
