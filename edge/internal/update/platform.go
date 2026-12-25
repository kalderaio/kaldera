package update

import (
	"runtime"
	"runtime/debug"
	"strings"
)

// Platform is the build platform this agent runs on, named like the release builds: linux-arm64, linux-armv7.
func Platform() string {
	var settings []debug.BuildSetting
	if bi, ok := debug.ReadBuildInfo(); ok {
		settings = bi.Settings
	}
	return platformOf(runtime.GOOS, runtime.GOARCH, settings)
}

func platformOf(goos, goarch string, settings []debug.BuildSetting) string {
	p := goos + "-" + goarch
	if goarch != "arm" {
		return p
	}
	for _, s := range settings {
		if s.Key == "GOARM" {
			v, _, _ := strings.Cut(s.Value, ",") // "7,softfloat"
			return p + "v" + v
		}
	}
	return p
}
