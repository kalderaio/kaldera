package events

import (
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/authz/authztest"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken"
	"github.com/openkaldera/kaldera/platform/internal/signedtoken/signedtokentest"
)

func appToken(t *testing.T, subject, app string) string {
	t.Helper()
	return signedtokentest.Sign(t, signedtoken.Claims{Subject: subject, Kind: signedtoken.KindExchange, Audience: app,
		ExpiresAt: time.Now().Add(time.Hour).Unix()}, time.Now())
}

// A token exchanged for an external app reads and writes only what IAM approved the app for, even for an analyst.
func TestAppTokensAreNarrowed(t *testing.T) {
	e := setup(t)
	authztest.ExternalApps(e.store.Authz, map[string][]string{
		"reader": {"events.events.get", "events.catalogues.list", "events.catalogues.get"},
		"other":  {"fdsnws.stations.read"},
	})
	code, _, b := e.do("POST", "/v1/events", analyst, input("2026-11-28T01:00:00Z", "VTA"))
	if code != 201 {
		t.Fatalf("the analyst's own token: %d %s", code, b)
	}
	ev := e.event(b)
	reader, other := appToken(t, "ana", "reader"), appToken(t, "ana", "other")
	if code, _, _ := e.do("POST", "/v1/events", reader, input("2026-11-28T02:00:00Z", "VTA")); code != 403 {
		t.Errorf("an app without events.events.create created an event: %d", code)
	}
	if code, _, _ := e.do("GET", "/v1/events/"+ev.ID, reader, nil); code != 200 {
		t.Errorf("the app's declared read: %d", code)
	}
	if code, _, _ := e.do("GET", "/v1/events/"+ev.ID, other, nil); code == 200 {
		t.Error("an app without events.events.get read an event")
	}
	if code, _, b := e.do("GET", "/v1/catalogues", other, nil); code != 200 || string(b) != `{"catalogues":[]}`+"\n" {
		t.Errorf("catalogues for an app without events.catalogues.list: %d %s", code, b)
	}
	if code, _, _ := e.do("GET", "/v1/events/"+ev.ID, appToken(t, "ana", "unregistered"), nil); code == 200 {
		t.Error("an unregistered app read an event")
	}
}
