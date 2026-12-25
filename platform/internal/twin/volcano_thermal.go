package twin

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

// ThermalSources is what the volcano twin reads of the thermal service: the volcano's cameras with their regions of
// interest and standing alarms, a camera's region temperatures over a window, and the satellite hotspot overpasses.
type ThermalSources interface {
	ThermalOverview(ctx context.Context, volcano string) (*ThermalOverview, error)
	ThermalSeries(ctx context.Context, sid string, from, to time.Time) (*ThermalSeries, error)
	ThermalVRP(ctx context.Context, volcano string, from, to time.Time) (*ThermalVRP, error)
}

type ThermalSample struct {
	At        time.Time `json:"at"`
	MaxC      float64   `json:"max_c"`
	MeanC     float64   `json:"mean_c"`
	P95C      float64   `json:"p95_c"`
	BaselineC *float64  `json:"baseline_c"`
	Z         *float64  `json:"z"`
	Anomalous bool      `json:"anomalous"`
}

func (s ThermalSample) metric(name string) float64 {
	switch name {
	case "max":
		return s.MaxC
	case "mean":
		return s.MeanC
	}
	return s.P95C
}

type ThermalAlarm struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Level     string    `json:"level"`
	Value     float64   `json:"value"`
	Threshold *float64  `json:"threshold"`
	At        time.Time `json:"at"`
	Camera    *string   `json:"camera"`
	ROI       *string   `json:"roi"`
	Detail    string    `json:"detail"`
}

type ThermalOverview struct {
	Cameras []struct {
		SID         string `json:"sid"`
		Station     string `json:"station"`
		Label       string `json:"label"`
		Enabled     bool   `json:"enabled"`
		LatestFrame *struct {
			At     time.Time `json:"at"`
			Status string    `json:"status"`
		} `json:"latest_frame"`
		ROIs []struct {
			ID         string         `json:"id"`
			Label      string         `json:"label"`
			Kind       string         `json:"kind"`
			Metric     string         `json:"metric"`
			ThresholdC *float64       `json:"threshold_c"`
			Latest     *ThermalSample `json:"latest"`
		} `json:"rois"`
	} `json:"cameras"`
	Hotspots struct {
		RadiusKm     float64    `json:"radius_km"`
		Count24h     int        `json:"count_24h"`
		Count7d      int        `json:"count_7d"`
		LastAt       *time.Time `json:"last_at"`
		PeakVRP24hMW *float64   `json:"peak_vrp_24h_mw"`
		PeakVRP7dMW  *float64   `json:"peak_vrp_7d_mw"`
	} `json:"hotspots"`
	Alarms []ThermalAlarm `json:"alarms"`
}

type ThermalSeries struct {
	Series []struct {
		ROI     string          `json:"roi"`
		Metric  string          `json:"metric"`
		Samples []ThermalSample `json:"samples"`
	} `json:"series"`
}

type ThermalVRP struct {
	Overpasses []struct {
		At     time.Time `json:"at"`
		Pixels int       `json:"pixels"`
		VRPMW  *float64  `json:"vrp_mw"`
	} `json:"overpasses"`
}

// ThermalOverview is the volcano's cameras and hotspot summary; ErrNoSource when the thermal service does not know
// the volcano (it has no position in the registry).
func (h *HTTPSources) ThermalOverview(ctx context.Context, volcano string) (*ThermalOverview, error) {
	res, err := h.getAllowing(ctx, h.Thermal, "/v1/overview", url.Values{"volcano": {volcano}}, http.StatusNotFound)
	if err != nil {
		return nil, err
	}
	if res == nil {
		return nil, ErrNoSource
	}
	defer res.Body.Close()
	var r ThermalOverview
	if err := json.NewDecoder(res.Body).Decode(&r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) ThermalSeries(ctx context.Context, sid string, from, to time.Time) (*ThermalSeries, error) {
	var r ThermalSeries
	if err := h.getJSON(ctx, h.Thermal, "/v1/cameras/"+url.PathEscape(sid)+"/series", url.Values{"from": {rfc(from)}, "to": {rfc(to)}}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

func (h *HTTPSources) ThermalVRP(ctx context.Context, volcano string, from, to time.Time) (*ThermalVRP, error) {
	var r ThermalVRP
	if err := h.getJSON(ctx, h.Thermal, "/v1/hotspots/vrp", url.Values{"volcano": {volcano}, "from": {rfc(from)}, "to": {rfc(to)}}, &r); err != nil {
		return nil, err
	}
	return &r, nil
}

type noThermalSources struct{}

func (noThermalSources) ThermalOverview(context.Context, string) (*ThermalOverview, error) {
	return nil, ErrNoSource
}
func (noThermalSources) ThermalSeries(context.Context, string, time.Time, time.Time) (*ThermalSeries, error) {
	return nil, ErrNoSource
}
func (noThermalSources) ThermalVRP(context.Context, string, time.Time, time.Time) (*ThermalVRP, error) {
	return nil, ErrNoSource
}

func (s *Service) tsrc() ThermalSources {
	if t, ok := s.vsrc().(ThermalSources); ok {
		return t
	}
	return noThermalSources{}
}

// ThermalROIState is a region of interest's latest reading and, per bin, its hottest value (in the region's
// metric) and how many readings were anomalous against the rolling baseline.
type ThermalROIState struct {
	ID         string          `json:"id"`
	Label      string          `json:"label"`
	Kind       string          `json:"kind"`
	Metric     string          `json:"metric"`
	ThresholdC *float64        `json:"threshold_c"`
	Latest     *ThermalReading `json:"latest"`
	PeakC      []*float64      `json:"peak_c"`
	Anomalies  []int           `json:"anomalies"`
}

type ThermalReading struct {
	At        time.Time `json:"at"`
	ValueC    float64   `json:"value_c"`
	BaselineC *float64  `json:"baseline_c"`
	Z         *float64  `json:"z"`
	Anomalous bool      `json:"anomalous"`
}

type ThermalCamera struct {
	SID           string            `json:"sid"`
	Station       string            `json:"station"`
	Label         string            `json:"label"`
	Enabled       bool              `json:"enabled"`
	LatestFrameAt *time.Time        `json:"latest_frame_at"`
	ROIs          []ThermalROIState `json:"rois"`
}

// ThermalHotspots are the satellite hotspots near the volcano: the service's summary and, per bin, the hotspot
// pixels and the highest overpass VRP (MW).
type ThermalHotspots struct {
	RadiusKm     float64    `json:"radius_km"`
	Count24h     int        `json:"count_24h"`
	Count7d      int        `json:"count_7d"`
	LastAt       *time.Time `json:"last_at"`
	PeakVRP24hMW *float64   `json:"peak_vrp_24h_mw"`
	Pixels       []int      `json:"pixels"`
	VRPMW        []*float64 `json:"vrp_mw"`
}

type ThermalPart struct {
	Part
	Cameras  []ThermalCamera `json:"cameras"`
	Hotspots ThermalHotspots `json:"hotspots"`
	Alarms   []ThermalAlarm  `json:"alarms"`
}

func (s *Service) thermalPart(ctx context.Context, c *volcanoCall, b bins, to time.Time) ThermalPart {
	out := ThermalPart{Cameras: []ThermalCamera{}, Alarms: []ThermalAlarm{}, Hotspots: ThermalHotspots{Pixels: make([]int, b.n), VRPMW: make([]*float64, b.n)}}
	if !c.access.thermal {
		out.Part = Part{PartForbidden}
		return out
	}
	vid := c.volcano.ID
	ov, err := fetch(s, key("thermal-overview", vid), func() (*ThermalOverview, error) { return s.tsrc().ThermalOverview(ctx, vid) })
	out.Part = partFor(true, err)
	if err != nil {
		return out
	}
	h := ov.Hotspots
	out.Hotspots.RadiusKm, out.Hotspots.Count24h, out.Hotspots.Count7d, out.Hotspots.LastAt, out.Hotspots.PeakVRP24hMW = h.RadiusKm, h.Count24h, h.Count7d, h.LastAt, h.PeakVRP24hMW
	out.Alarms = append(out.Alarms, ov.Alarms...)

	var wg sync.WaitGroup
	cams := make([]ThermalCamera, len(ov.Cameras))
	for i, cam := range ov.Cameras {
		tc := ThermalCamera{SID: cam.SID, Station: cam.Station, Label: cam.Label, Enabled: cam.Enabled, ROIs: []ThermalROIState{}}
		if cam.LatestFrame != nil {
			at := cam.LatestFrame.At
			tc.LatestFrameAt = &at
		}
		metrics := map[string]string{}
		for _, r := range cam.ROIs {
			rs := ThermalROIState{ID: r.ID, Label: r.Label, Kind: r.Kind, Metric: r.Metric, ThresholdC: r.ThresholdC, PeakC: make([]*float64, b.n), Anomalies: make([]int, b.n)}
			if r.Latest != nil {
				rs.Latest = &ThermalReading{At: r.Latest.At, ValueC: round(r.Latest.metric(r.Metric), 2), BaselineC: r.Latest.BaselineC, Z: r.Latest.Z, Anomalous: r.Latest.Anomalous}
			}
			metrics[r.ID] = r.Metric
			tc.ROIs = append(tc.ROIs, rs)
		}
		cams[i] = tc
		wg.Add(1)
		go func(i int, sid string) {
			defer wg.Done()
			sr, err := fetch(s, key("thermal-series", sid, b.from, to.Truncate(time.Minute)), func() (*ThermalSeries, error) {
				return s.tsrc().ThermalSeries(ctx, sid, b.from, to)
			})
			if err != nil || sr == nil {
				return
			}
			for _, ser := range sr.Series {
				j := slices.IndexFunc(cams[i].ROIs, func(r ThermalROIState) bool { return r.ID == ser.ROI })
				if j < 0 {
					continue
				}
				roi := &cams[i].ROIs[j]
				metric := metrics[ser.ROI]
				for _, p := range ser.Samples {
					k := b.index(p.At)
					if k < 0 {
						continue
					}
					if v := round(p.metric(metric), 2); roi.PeakC[k] == nil || v > *roi.PeakC[k] {
						roi.PeakC[k] = &v
					}
					if p.Anomalous {
						roi.Anomalies[k]++
					}
				}
			}
		}(i, cam.SID)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		vrp, err := fetch(s, key("thermal-vrp", vid, b.from, to.Truncate(time.Minute)), func() (*ThermalVRP, error) {
			return s.tsrc().ThermalVRP(ctx, vid, b.from, to)
		})
		if err != nil || vrp == nil {
			return
		}
		for _, p := range vrp.Overpasses {
			k := b.index(p.At)
			if k < 0 {
				continue
			}
			out.Hotspots.Pixels[k] += p.Pixels
			if p.VRPMW != nil && (out.Hotspots.VRPMW[k] == nil || *p.VRPMW > *out.Hotspots.VRPMW[k]) {
				v := *p.VRPMW
				out.Hotspots.VRPMW[k] = &v
			}
		}
	}()
	wg.Wait()
	slices.SortFunc(cams, func(a, b ThermalCamera) int { return strings.Compare(a.SID, b.SID) })
	out.Cameras = append(out.Cameras, cams...)
	return out
}
