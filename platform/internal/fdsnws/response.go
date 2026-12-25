package fdsnws

import (
	"net/http"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// ChannelResponse is the body of GET /v1/response: one stream epoch's orientation, position and instrument
// response, for clients that remove the response themselves.
type ChannelResponse struct {
	SID        string     `json:"sid"`
	Network    string     `json:"network"`
	Station    string     `json:"station"`
	Location   string     `json:"location"`
	Channel    string     `json:"channel"`
	SampleRate float64    `json:"sample_rate"`
	AzimuthDeg float64    `json:"azimuth_deg"`
	DipDeg     float64    `json:"dip_deg"`
	Latitude   float64    `json:"latitude"`
	Longitude  float64    `json:"longitude"`
	ElevationM float64    `json:"elevation_m"`
	Start      *time.Time `json:"start,omitempty"`
	End        *time.Time `json:"end,omitempty"`
	// Sensitivity is the overall gain alone, when the registry has no stages; nil when it has neither.
	Sensitivity *Sensitivity        `json:"sensitivity"`
	Response    *inventory.Response `json:"response"`
}

type Sensitivity struct {
	Value      float64 `json:"value"`
	Frequency  float64 `json:"frequency"`
	InputUnits string  `json:"input_units"`
}

func (s *Service) response(w http.ResponseWriter, r *http.Request) {
	tok, readable, ok := s.Access.Require(w, r, s.Auth, "fdsnws.stations.read")
	if !ok {
		return
	}
	q := r.URL.Query()
	sid := q.Get("sid")
	if _, err := mseed3.ParseSID(sid); err != nil {
		jsonError(w, http.StatusBadRequest, err.Error())
		return
	}
	at := s.now()
	if v := q.Get("time"); v != "" {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			jsonError(w, http.StatusBadRequest, "time must be an RFC 3339 time")
			return
		}
		at = t
	}
	for _, n := range s.inv().Networks {
		for _, st := range n.Stations {
			for _, x := range st.Streams {
				if x.SID != sid || !inventory.Sampled(x.Kind) || (x.Start != nil && at.Before(*x.Start)) || (x.End != nil && !at.Before(*x.End)) {
					continue
				}
				if !readable.Has(st.Code) {
					w.WriteHeader(http.StatusNoContent)
					return
				}
				precise, ok := s.precise(w, r, tok, st.Restricted)
				if !ok {
					return
				}
				p := precise(st)
				out := ChannelResponse{SID: x.SID, Network: n.Code, Station: st.Code, Location: x.Location, Channel: x.Channel,
					SampleRate: x.SampleRate, AzimuthDeg: x.AzimuthDeg, DipDeg: x.DipDeg, Latitude: p.Latitude,
					Longitude: p.Longitude, ElevationM: p.ElevationM, Start: x.Start, End: x.End, Response: x.Response}
				if x.Response == nil && x.Gain > 0 && x.GainUnit != "" {
					out.Sensitivity = &Sensitivity{Value: x.Gain, Frequency: x.GainFrequency, InputUnits: x.GainUnit}
				}
				writeJSON(w, http.StatusOK, out)
				return
			}
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
