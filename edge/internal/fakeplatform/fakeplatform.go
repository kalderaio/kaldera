// Package fakeplatform helps tests stand in for platform services.
package fakeplatform

import (
	"compress/gzip"
	"net/http"
)

// Gunzip decompresses gzip request bodies before h sees them, as the platform's services do.
func Gunzip(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Content-Encoding") == "gzip" {
			zr, err := gzip.NewReader(r.Body)
			if err != nil {
				http.Error(w, "invalid gzip", http.StatusBadRequest)
				return
			}
			defer zr.Close()
			r.Body = zr
			r.Header.Del("Content-Encoding")
		}
		h.ServeHTTP(w, r)
	})
}
