package aviation

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

// What Broadcast refused is read from its code, never from its words.
func TestBroadcastRefusalsGoByCode(t *testing.T) {
	code := ""
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = io.WriteString(w, `{"error":"approve approval approved","code":"`+code+`","request_id":"r"}`)
	}))
	defer srv.Close()
	b := &HTTPBroadcast{URL: srv.URL, Token: "t"}
	ctx := context.Background()
	for c, want := range map[string]struct{ needsApproval, submitFails bool }{
		"broadcast.approval_required":   {true, false},
		"broadcast.approval_not_needed": {false, false},
		"broadcast.already_sent":        {false, false},
		"broadcast.not_ready":           {false, true},
	} {
		code = c
		if err := b.Send(ctx, "bc-1"); err == nil || errors.Is(err, ErrApprovalNeeded) != want.needsApproval {
			t.Errorf("send, %s: %v", c, err)
		}
		if waits, err := b.Submit(ctx, "bc-1"); waits || (err != nil) != want.submitFails {
			t.Errorf("submit, %s: %v %v", c, waits, err)
		}
	}
}
