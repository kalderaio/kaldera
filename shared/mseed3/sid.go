package mseed3

import (
	"fmt"
	"strings"
)

// NSLC is a SEED-style channel identity derived from an FDSN Source Identifier.
type NSLC struct {
	Network, Station, Location, Channel string
}

// ParseSID splits an FDSN Source Identifier, FDSN:NET_STA_LOC_BAND_SOURCE_SUBSOURCE, into NSLC codes.
// The channel is band + source + subsource, which is the SEED 2.4 channel code when each part is one character.
func ParseSID(sid string) (NSLC, error) {
	rest, ok := strings.CutPrefix(sid, "FDSN:")
	if !ok {
		return NSLC{}, fmt.Errorf("mseed3: source identifier %q does not start with FDSN:", sid)
	}
	p := strings.Split(rest, "_")
	if len(p) != 6 || p[0] == "" || p[1] == "" || p[3] == "" || p[4] == "" {
		return NSLC{}, fmt.Errorf("mseed3: source identifier %q needs NET_STA_LOC_BAND_SOURCE_SUBSOURCE", sid)
	}
	for _, s := range p {
		if strings.ContainsAny(s, "./\\ ") {
			return NSLC{}, fmt.Errorf("mseed3: source identifier %q has an invalid character", sid)
		}
	}
	return NSLC{Network: p[0], Station: p[1], Location: p[2], Channel: p[3] + p[4] + p[5]}, nil
}

// SID builds a Source Identifier from SEED 2.4 codes. The channel must be three characters.
func SID(network, station, location, channel string) (string, error) {
	if len(channel) != 3 {
		return "", fmt.Errorf("mseed3: channel %q must be 3 characters", channel)
	}
	if network == "" || station == "" {
		return "", fmt.Errorf("mseed3: network and station are required")
	}
	return fmt.Sprintf("FDSN:%s_%s_%s_%c_%c_%c", network, station, location, channel[0], channel[1], channel[2]), nil
}

// String renders NET.STA.LOC.CHA.
func (n NSLC) String() string {
	return n.Network + "." + n.Station + "." + n.Location + "." + n.Channel
}
