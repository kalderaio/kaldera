package iam

import (
	"net/http"
	"testing"
	"time"
)

func TestLimiter(t *testing.T) {
	l := newLimiter()
	now := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	for i := 0; i < 3; i++ {
		if b, _ := l.blocked("k", 3, now); b {
			t.Fatalf("blocked after %d failures", i)
		}
		l.fail("k", now)
	}
	b, wait := l.blocked("k", 3, now.Add(time.Minute))
	if !b || wait != loginWindow-time.Minute {
		t.Fatalf("blocked=%v wait=%s", b, wait)
	}
	if b, _ := l.blocked("k", 3, now.Add(loginWindow)); b {
		t.Fatal("still blocked after the window")
	}
	l.fail("k", now)
	l.reset("k")
	if b, _ := l.blocked("k", 1, now); b {
		t.Fatal("reset did not clear")
	}
}

func TestClientIPIgnoresForgedForwardedFor(t *testing.T) {
	r, _ := http.NewRequest("POST", "/", nil)
	r.RemoteAddr = "10.0.0.5:4000" // the ingress controller
	r.Header.Set("X-Forwarded-For", "6.6.6.6, 203.0.113.7")
	t.Setenv("IAM_TRUST_PROXY", "")
	if ip := clientIP(r); ip != "10.0.0.5" {
		t.Fatalf("without trusted proxies: %s", ip)
	}
	t.Setenv("IAM_TRUST_PROXY", "true") // one hop: the ingress appended the real client, 203.0.113.7
	if ip := clientIP(r); ip != "203.0.113.7" {
		t.Fatalf("one trusted hop: %s (the forged 6.6.6.6 must never be used)", ip)
	}
	t.Setenv("IAM_TRUST_PROXY_HOPS", "2")
	if ip := clientIP(r); ip != "6.6.6.6" {
		t.Fatalf("two trusted hops: %s", ip)
	}
}
