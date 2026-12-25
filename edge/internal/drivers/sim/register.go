package sim

import (
	"encoding/json"

	"github.com/openkaldera/kaldera/edge/driver"
)

// The simulator reads {"anomaly_every": N} from its configuration and simulates the station's channels, or a default
// set when the station has none yet.
func init() {
	driver.Register("sim", func(e driver.Env) (driver.Driver, error) {
		var c struct {
			AnomalyEvery uint64 `json:"anomaly_every"`
		}
		if raw := e.Config["sim"]; raw != "" {
			if err := json.Unmarshal([]byte(raw), &c); err != nil {
				return nil, err
			}
		}
		chans := make([]Channel, 0, len(e.Channels))
		for _, ch := range e.Channels {
			chans = append(chans, Channel{ID: ch.ID, Unit: ch.Unit})
		}
		if len(chans) == 0 {
			chans = DefaultChannels()
		}
		return New(Options{StationID: e.StationID, Channels: chans, AnomalyEvery: c.AnomalyEvery}, e.LastSeq), nil
	})
}
