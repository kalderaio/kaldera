package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/audittrail"
)

type entries []audittrail.Entry

func (e *entries) Add(x audittrail.Entry) { *e = append(*e, x) }

func TestEveryChangeOfAServiceIsRecorded(t *testing.T) {
	mux := http.NewServeMux()
	h := func(w http.ResponseWriter, r *http.Request) {
		audittrail.Identify(r.Context(), "user:ana@x.test", "")
		if r.URL.Query().Has("no") {
			w.WriteHeader(http.StatusConflict)
		}
	}
	mux.HandleFunc("GET /v1/gauges/{id}", h)
	mux.HandleFunc("DELETE /v1/gauges/{id}", h)
	var got entries
	srv := middleware("lahar", &got, mux)
	for _, r := range []*http.Request{
		httptest.NewRequest("GET", "/v1/gauges/g1", nil),
		httptest.NewRequest("DELETE", "/v1/gauges/g1?no", nil),
		httptest.NewRequest("DELETE", "/v1/gauges/g1", nil),
	} {
		srv.ServeHTTP(httptest.NewRecorder(), r)
	}
	if len(got) != 1 || got[0].Action != "gauge.delete" || got[0].Target != "/v1/gauges/g1" || got[0].Service != "lahar" {
		t.Errorf("%+v", got)
	}
}
