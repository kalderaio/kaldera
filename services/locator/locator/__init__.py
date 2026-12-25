"""locator: hypocentres for catalogue events, from their P and S picks.

Follows the catalogue and locates every event with picks on at least three stations and four phases, writing the
origin with PUT /v1/events/{id}/origin (locator on the catalogue) for the version it was computed from; a newer change
makes it obsolete (409) and is located instead. Writing an origin does not change the event's version. Every run adds
an origin and the earlier ones stay as history; a change that leaves the picks alone is not located again. Which
origin is preferred is the catalogue's rule (the volcano's location.preference) unless a reviewer chose one.

The associator (locator.associate, run by the leader when the volcano's picks.associator is on) groups the
pickers' unassociated P and S picks into automatic events by travel times from a grid of sources in the volcano's
model, and posts them linking the picks by id; the locator then locates them. It lives here because the locator
already has the stations' positions, the velocity models and the leader election it needs.

Method, from the volcano's location settings: nonlinloc when it has a layered model (location.model), else homogeneous.

nonlinloc-<model>-v<version> (NonLinLoc, Lomax, run as separate programs):
  - The model: layers of top_km (below sea level, negative above), vp_km_s and vp_vs; the first layer also fills
    everything above it. Stations sit at their elevations, so topography counts.
  - Travel times: Vel2Grid and Grid2Time (Podvin-Lecomte finite differences) on a 2-D grid (search.grid_km, default
    100 m) per station and phase, around the summit in an azimuthal equidistant projection. Cached under
    $LOCATOR_DATA/grids by a hash of the model, grid, projection and stations, and recomputed only when one changes.
  - The search: oct-tree over the search volume (radius_km around the summit, summit height down to max_depth_km)
    with the equal differential time likelihood (EDT_OT_WT), which tolerates outlier picks. Picks keep their
    uncertainty (default 0.05 s P, 0.1 s S); the model error is 2% of the travel time, 0.01 to 0.5 s.
  - It writes the maximum-likelihood hypocentre; the 1-sigma horizontal ellipse and depth uncertainty from the
    covariance of the location's probability density; NonLinLoc's residual and weight per arrival; RMS and gap.
  - A solution on the volume's floor or rim, or one NonLinLoc does not mark LOCATED, is not written. When NonLinLoc
    fails or times out (search.timeout_s), the event is not located by another method: the failure is logged, and
    /readyz reports not ready after three in a row.
  - Station corrections (LOCDELAY per station and phase) are applied only when corrections.enabled; `locator
    corrections` estimates them by NonLinLoc's iteration over a period's well-located events (corrections.max_rms_s,
    min_phases, max_gap_deg, max_ellipsoid_km) into corrections.path (default $LOCATOR_DATA/corrections).

grid-l2-homogeneous-v1, when the volcano has no layered model or location.method is homogeneous:
  - Travel times in a homogeneous half-space (vp_km_s and vp_vs) from each station's position and elevation.
  - Nested grid search for the least-squares solution, origin time solved per node: 1 km over the search volume,
    then 250 m and 50 m. A pick with residual over 1 s is dropped once and the event relocated, if enough remain.
  - Covariance from the likelihood exp(-chi^2/2) on a 100 m grid around the solution gives the 1-sigma ellipse and
    depth uncertainty, scaled by the reduced chi-square when above 1.
  - A homogeneous model biases absolute depths; only relative patterns are trusted.

growclust-<model>-v<version> (`locator relocate`, a batch over a period; GrowClust, Trugman and Shearer):
  - Events with a NonLinLoc origin in the volcano's current model; pairs within relocation.max_pair_km (default 2),
    each event keeping its max_neighbours (20) nearest, with at least min_stations common stations.
  - Differential times from the picks, replaced where the waveforms correlate: P and S windows around the picks
    (p_window_s, s_window_s), band-pass filter_hz, lag within max_lag_s, kept at cc >= min_cc (0.7). A differential
    time from picks alone weighs catalogue_cc.
  - GrowClust in the same layered model, depths below a datum at the highest station or summit (stations on it).
    Events that join a cluster get a relocated origin; the uncertainty is relative, from the bootstrap (bootstrap
    resamples, default 30). The absolute origin is left as it is.
"""

from .geometry import Station
from .locate import MIN_PHASES, MIN_STATIONS, Pick, locate
from .velocity import Homogeneous

__all__ = ["MIN_PHASES", "MIN_STATIONS", "Homogeneous", "Pick", "Station", "locate"]
