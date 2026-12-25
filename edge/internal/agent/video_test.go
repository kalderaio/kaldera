package agent

import (
	"testing"

	"github.com/openkaldera/kaldera/edge/internal/segments"
)

func TestIsVideo(t *testing.T) {
	for _, c := range []struct {
		col  segments.Collector
		want bool
	}{
		{segments.Collector{Patterns: []string{"*.mp4"}, Timing: "mtime"}, true},
		{segments.Collector{ContentType: "video/mp4"}, true},
		{segments.Collector{Patterns: []string{"*.jpg"}, ContentType: "image/jpeg"}, false},
		{segments.Collector{}, false},
	} {
		if got := isVideo(&c.col); got != c.want {
			t.Errorf("isVideo(%+v) = %v", c.col, got)
		}
	}
}
