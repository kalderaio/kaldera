package fdsnws

import (
	"net/http"
	"net/http/httputil"
	"net/url"
)

// EventProxy serves the FDSN event service beside dataselect and station by forwarding it to the events service,
// which holds the catalogue and decides who reads it. The caller's token goes with the request.
func EventProxy(events *url.URL) http.Handler {
	rp := httputil.NewSingleHostReverseProxy(events)
	rp.ErrorHandler = func(w http.ResponseWriter, _ *http.Request, _ error) {
		fdsnError(w, http.StatusServiceUnavailable, "the event catalogue is unavailable")
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			fdsnError(w, http.StatusMethodNotAllowed, "the event service answers GET")
			return
		}
		rp.ServeHTTP(w, r)
	})
}
