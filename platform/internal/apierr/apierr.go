// Package apierr is the one shape of a refused request, and the codes it can carry. The codes are generated from
// contracts/errors.yaml, which says of each why it happens and what to do; a code that is not there does not compile.
package apierr

import (
	"encoding/json"
	"net/http"
)

// Code is an entry of the catalogue.
type Code struct {
	name   string
	status int
	retry  bool
}

func (c Code) String() string { return c.name }

// Status is the HTTP status the code is always sent with.
func (c Code) Status() int { return c.status }

// Retry reports whether the same request can succeed later with nothing changed.
func (c Code) Retry() bool { return c.retry }

// Reply is the body of every refusal.
type Reply struct {
	// Error says what is wrong, for people. Programs go by Code.
	Error string `json:"error"`
	Code  string `json:"code"`
	// RequestID finds the request in the logs; the same as the X-Request-Id header.
	RequestID string `json:"request_id"`
	// Field names the field or parameter at fault, when it is one.
	Field   string         `json:"field,omitempty"`
	Details map[string]any `json:"details,omitempty"`
}

// Write answers with code, its status and msg.
func Write(w http.ResponseWriter, code Code, msg string) {
	WriteReply(w, code, Reply{Error: msg})
}

// WriteReply is Write for a refusal with a field or details. It fills in the code and the request's ID.
func WriteReply(w http.ResponseWriter, code Code, r Reply) {
	r.Code, r.RequestID = code.name, w.Header().Get("X-Request-Id")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code.status)
	_ = json.NewEncoder(w).Encode(r)
}
