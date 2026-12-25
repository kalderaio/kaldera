package broadcast

import (
	"strings"
	"testing"
	"time"
)

func TestNormalisePhone(t *testing.T) {
	for in, want := range map[string]string{"0812-0000-1234": "+6281200001234", "62 812 0000 1234": "+6281200001234", "+62 (812) 0000.1234": "+6281200001234",
		"0062812000012345": "+62812000012345", "12": "", "": "", "+0812": "", "abc": ""} {
		if got := NormalisePhone(in); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
	if formatPhone("+6281200001234") != "+62 812-0000-1234" {
		t.Error(formatPhone("+6281200001234"))
	}
}

func TestSMSSegments(t *testing.T) {
	for _, c := range []struct {
		text string
		want int
	}{{"", 0}, {strings.Repeat("a", 160), 1}, {strings.Repeat("a", 161), 2}, {strings.Repeat("a", 306), 2}, {strings.Repeat("a", 307), 3},
		{strings.Repeat("€", 80), 1}, {strings.Repeat("€", 81), 2}, {strings.Repeat("é", 70), 1}, {"ü" + strings.Repeat("ş", 70), 2}} {
		if got := smsSegments(c.text); got != c.want {
			t.Errorf("%d chars %q…: %d segments, want %d", len([]rune(c.text)), string([]rune(c.text)[:min(3, len([]rune(c.text)))]), got, c.want)
		}
	}
}

func TestReleaseTime(t *testing.T) {
	q := QuietHours{Enabled: true, Start: "21:00", End: "06:00", Timezone: "Asia/Jakarta"}
	at := func(h, m int) time.Time { return time.Date(2026, 11, 2, h, m, 0, 0, time.UTC).Add(-7 * time.Hour) } // Jakarta wall clock
	for _, c := range []struct {
		at, want time.Time
		priority string
	}{
		{at(10, 0), at(10, 0), "routine"},
		{at(21, 0), at(30, 0), "routine"},
		{at(23, 30), at(30, 0), "advisory"},
		{at(5, 59), at(6, 0), "routine"},
		{at(6, 0), at(6, 0), "routine"},
		{at(23, 30), at(23, 30), "warning"},
		{at(2, 0), at(2, 0), "emergency"},
	} {
		if got := releaseTime(c.at, q, c.priority); !got.Equal(c.want) {
			t.Errorf("%s at %s: %s, want %s", c.priority, c.at, got, c.want)
		}
	}
	day := QuietHours{Enabled: true, Start: "12:00", End: "13:00", Timezone: "UTC"}
	if got := releaseTime(time.Date(2026, 1, 1, 12, 30, 0, 0, time.UTC), day, "routine"); got.Hour() != 13 {
		t.Errorf("a window within the day: %s", got)
	}
	q.Enabled = false
	if got := releaseTime(at(23, 0), q, "routine"); !got.Equal(at(23, 0)) {
		t.Error("disabled quiet hours hold nothing")
	}
}

func TestClassify(t *testing.T) {
	st := defaultSettings()
	for text, want := range map[string]string{"STOP": "stop", " stop. ": "stop", "Berhenti": "stop", "stop sending at night please": "other",
		"Diterima, dimengerti.": "ack", "1": "ack", "Is road 1 open?": "question", "Mohon info titik kumpul terdekat.": "question", "Terima kasih": "other", "start": "start", "MULAI": "start"} {
		if got := classify(text, st); got != want {
			t.Errorf("%q: %s, want %s", text, got, want)
		}
	}
}

func TestRenderAndVariables(t *testing.T) {
	vs := []Variant{{Language: "id", EmailSubject: "{{volcano}} {{ level }}", EmailBody: "Yth. {{name}}", SMSBody: "{{area}}"}}
	if got := strings.Join(templateVariables(vs, nil), ","); got != "name,area,level,volcano" {
		t.Fatalf("variables: %s", got)
	}
	if got := strings.Join(broadcastVariables(vs, []string{"email"}), ","); got != "level,volcano" {
		t.Fatalf("broadcast variables on email: %s", got)
	}
	if got := render("Halo {{name}}, {{level}}", map[string]string{"name": "Rina"}); got != "Halo Rina, [level]" {
		t.Fatal(got)
	}
	if v := pickVariant(vs, "auto", "en"); v.Language != "id" {
		t.Fatal("falls back to the first written language")
	}
}

func TestSealer(t *testing.T) {
	s, err := NewSealer([]byte(strings.Repeat("0f", 32)))
	if err != nil {
		t.Fatal(err)
	}
	sealed := s.seal("p@ss", "email", "smtp_password")
	if strings.Contains(sealed, "p@ss") {
		t.Fatal("sealed")
	}
	if got, err := s.open(sealed, "email", "smtp_password"); err != nil || got != "p@ss" {
		t.Fatalf("open: %q %v", got, err)
	}
	if _, err := s.open(sealed, "sms", "api_key"); err == nil {
		t.Fatal("a sealed value is bound to its channel and name")
	}
	other, _ := NewSealer([]byte(strings.Repeat("1e", 32)))
	if _, err := other.open(sealed, "email", "smtp_password"); err == nil || !strings.Contains(err.Error(), "another key") {
		t.Fatalf("another key: %v", err)
	}
	if _, err := NewSealer([]byte("short")); err == nil {
		t.Fatal("a short key is refused")
	}
}

func TestDuplicatesCluster(t *testing.T) {
	cs := []*Contact{
		{ID: "a", DisplayName: "Bapak Slamet Riyadi", OrganisationID: "o", Phones: []Phone{{"mobile", "+6281200000001"}}},
		{ID: "b", DisplayName: "Slamet Riyadi", OrganisationID: "o"},
		{ID: "c", DisplayName: "Other", WhatsApp: "+6281200000001"},
		{ID: "d", DisplayName: "Slamat Riyadi", OrganisationID: "x"},
	}
	d := findDuplicates(cs, map[string]bool{})
	if len(d) != 1 || strings.Join(d[0].Contacts, ",") != "a,b,c" || strings.Join(d[0].Reasons, ",") != "same_phone,similar_name" {
		t.Fatalf("clusters: %+v", d)
	}
}
