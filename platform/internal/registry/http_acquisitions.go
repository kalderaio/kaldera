package registry

import (
	"net/http"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/auth"
)

func (a *API) createAcquisition(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b wire.Acquisition
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allow(w, r, who, "registry.acquisitions.create", acquisitionParents(d, b.StationCode, b.HostAssetID)...) {
		return
	}
	acq, err := a.Store.CreateAcquisition(who.Subject, b)
	respond(w, http.StatusCreated, acq, err)
}

type acquisitionPatchBody struct {
	Name          *string   `json:"display_name"`
	InstrumentIDs *[]string `json:"instrument_ids"`
	HostAssetID   *string   `json:"host_asset_id"`
	Method        *string   `json:"method"`
	StationCode   *string   `json:"station_code"`
	Protocol      *string   `json:"protocol"`
	Endpoint      *string   `json:"endpoint"`
	LinkIDs       *[]string `json:"link_ids"`
	Output        *string   `json:"output"`
	OutputDetail  *string   `json:"output_detail"`
	Software      *string   `json:"software"`
	State         *string   `json:"state"`
	Notes         *string   `json:"notes"`
	Reason        string    `json:"reason"`
}

func (a *API) updateAcquisition(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b acquisitionPatchBody
	if !decode(w, r, &b) {
		return
	}
	d, ok := a.doc(w)
	if !ok || !a.allowOn(w, r, who, "registry.acquisitions.update", "acquisition", r.PathValue("id")) {
		return
	}
	if i := acquisitionIndex(d, r.PathValue("id")); i >= 0 && (b.StationCode != nil || b.HostAssetID != nil) {
		cur := d.Acquisitions[i]
		station, host := cur.StationCode, cur.HostAssetID
		if b.StationCode != nil {
			station = *b.StationCode
		}
		if b.HostAssetID != nil {
			host = *b.HostAssetID
		}
		if !a.allow(w, r, who, "registry.acquisitions.create", acquisitionParents(d, station, host)...) {
			return
		}
	}
	acq, err := a.Store.UpdateAcquisition(who.Subject, r.PathValue("id"), AcquisitionPatch{
		Name: b.Name, InstrumentIDs: b.InstrumentIDs, HostAssetID: b.HostAssetID, Method: b.Method,
		StationCode: b.StationCode, Protocol: b.Protocol, Endpoint: b.Endpoint, LinkIDs: b.LinkIDs, Output: b.Output,
		OutputDetail: b.OutputDetail, Software: b.Software, State: b.State, Notes: b.Notes, Reason: b.Reason,
	})
	respond(w, http.StatusOK, acq, err)
}

func (a *API) deleteAcquisition(w http.ResponseWriter, r *http.Request, who auth.Token) {
	var b reasonBody
	if !decode(w, r, &b) || !a.allowOn(w, r, who, "registry.acquisitions.delete", "acquisition", r.PathValue("id")) {
		return
	}
	if err := a.Store.DeleteAcquisition(who.Subject, r.PathValue("id"), b.Reason); err != nil {
		fail(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
