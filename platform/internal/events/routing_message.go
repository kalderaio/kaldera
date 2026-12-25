package events

// Alert messages: short, in the observatory's language.

import (
	"fmt"
	"strings"
	"time"
)

var words = map[string]map[string]string{
	"id": {"critical": "KRITIS", "warning": "PERINGATAN", "info": "INFO", "firing": "aktif", "updated": "meningkat",
		"acknowledged": "ditanggapi oleh %s", "resolved": "selesai", "escalation": "belum ditanggapi setelah %s",
		"count": "%s kejadian %s dalam %s (ambang %s)", "energy_j": "energi %s dari %s dalam %s (ambang %s)",
		"magnitude_max": "magnitudo maks. %s dari %s dalam %s (ambang %s)", "since": "Sejak %s", "peak": "puncak %s",
		"test": "Pesan uji dari kaldera: saluran %s berfungsi."},
	"en": {"critical": "CRITICAL", "warning": "WARNING", "info": "INFO", "firing": "firing", "updated": "rising",
		"acknowledged": "acknowledged by %s", "resolved": "resolved", "escalation": "not acknowledged after %s",
		"count": "%s %s events in %s (threshold %s)", "energy_j": "energy %s from %s in %s (threshold %s)",
		"magnitude_max": "max. magnitude %s of %s in %s (threshold %s)", "since": "Since %s", "peak": "peak %s",
		"test": "Test message from kaldera: channel %s works."},
}

func formatValue(measure string, v float64) string {
	switch measure {
	case "energy_j":
		switch {
		case v >= 1e9:
			return fmt.Sprintf("%.2f GJ", v/1e9)
		case v >= 1e6:
			return fmt.Sprintf("%.1f MJ", v/1e6)
		}
		return fmt.Sprintf("%.0f J", v)
	case "magnitude_max":
		return fmt.Sprintf("ML %.1f", v)
	}
	return fmt.Sprintf("%.0f", v)
}

func formatWindow(s int) string {
	switch {
	case s%86400 == 0:
		return fmt.Sprintf("%d d", s/86400)
	case s%3600 == 0:
		return fmt.Sprintf("%d h", s/3600)
	case s%60 == 0:
		return fmt.Sprintf("%d min", s/60)
	}
	return fmt.Sprintf("%d s", s)
}

// Message renders a transition (or an escalation, with escalateAfter > 0) in a language.
func Message(lang string, a Alert, transition, actor string, escalateAfter int, loc *time.Location, consoleURL, volcanoName string) (subject, text string) {
	w := words[lang]
	if w == nil {
		w = words["en"]
	}
	state := w[transition]
	switch transition {
	case "acknowledged":
		state = fmt.Sprintf(w["acknowledged"], actor)
	case "escalation":
		state = fmt.Sprintf(w["escalation"], formatWindow(escalateAfter))
	}
	subject = fmt.Sprintf("%s · %s: %s (%s)", w[a.Severity], volcanoName, a.DisplayName, state)
	types := strings.Join(a.Types, ", ")
	value := fmt.Sprintf(w[a.Measure], formatValue(a.Measure, a.Value), types, formatWindow(a.WindowS), formatValue(a.Measure, a.Threshold))
	if loc == nil {
		loc = time.UTC
	}
	since := fmt.Sprintf(w["since"], a.StartedAt.In(loc).Format("2006-01-02 15:04 MST"))
	lines := []string{subject, value, since + " · " + fmt.Sprintf(w["peak"], formatValue(a.Measure, a.Peak))}
	if consoleURL != "" {
		lines = append(lines, strings.TrimRight(consoleURL, "/")+"/picker/alerts?alert="+a.ID)
	}
	return subject, strings.Join(lines, "\n")
}
