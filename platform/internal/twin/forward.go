package twin

import "math"

// Forward models of a deformation source in an elastic half-space. Positions are metres east and north of the summit,
// depths metres below it; a volume change or slip per year gives displacement per year.

const poisson = 0.25

// mogi is the surface displacement (east, north, up) at (e, n) of a point source at (se, sn, depth) changing volume
// by dv: the same model, units and Poisson's ratio as the deformation service's source fits.
func mogi(se, sn, depth, dv, e, n float64) (ue, un, uu float64) {
	de, dn := e-se, n-sn
	r3 := math.Pow(de*de+dn*dn+depth*depth, 1.5)
	c := (1 - poisson) * dv / math.Pi / r3
	return c * de, c * dn, c * depth
}

// mogiTilt is the radial ground tilt in radians, positive when the ground slopes down away from the source.
func mogiTilt(se, sn, depth, dv, e, n float64) float64 {
	r := math.Hypot(e-se, n-sn)
	return 3 * (1 - poisson) * dv * depth * r / (math.Pi * math.Pow(r*r+depth*depth, 2.5))
}

// Rect is a rectangular dislocation (Okada, 1985): its centroid, strike clockwise from north with the fault dipping
// to the right, dip from horizontal, length along strike, width down dip, and slip along strike, up dip and opening.
type Rect struct {
	E, N, Depth                  float64
	StrikeDeg, DipDeg            float64
	Length, Width                float64
	StrikeSlip, DipSlip, Opening float64
}

// okada is the surface displacement (east, north, up) of a rectangular dislocation at (e, n).
func okada(f Rect, e, n float64) (ue, un, uu float64) {
	st, dip := f.StrikeDeg*math.Pi/180, f.DipDeg*math.Pi/180
	cs, ss, cd, sd := math.Cos(st), math.Sin(st), math.Cos(dip), math.Sin(dip)
	// From the centroid to Okada's frame: x along strike, origin at the lower edge's start, d its depth.
	d := f.Depth + sd*f.Width/2
	ec := e - f.E + cs*cd*f.Width/2
	nc := n - f.N - ss*cd*f.Width/2
	x := cs*nc + ss*ec + f.Length/2
	y := ss*nc - cs*ec + cd*f.Width
	ux, uy, uz := okadaLocal(x, y, d, dip, f.Length, f.Width, f.StrikeSlip, f.DipSlip, f.Opening)
	return ss*ux - cs*uy, cs*ux + ss*uy, uz
}

// okadaLocal is Okada's (1985) surface displacement in the fault's own frame, with μ = λ (ν = 0.25).
func okadaLocal(x, y, d, dip, L, W, u1, u2, u3 float64) (ux, uy, uz float64) {
	cd, sd := math.Cos(dip), math.Sin(dip)
	p := y*cd + d*sd
	q := y*sd - d*cd
	k := okadaTerms{cd: cd, sd: sd, q: q}
	chinnery := func(f func(xi, eta float64) [3]float64) [3]float64 {
		a, b, c, dd := f(x, p), f(x, p-W), f(x-L, p), f(x-L, p-W)
		return [3]float64{a[0] - b[0] - c[0] + dd[0], a[1] - b[1] - c[1] + dd[1], a[2] - b[2] - c[2] + dd[2]}
	}
	s, ds, t := chinnery(k.strike), chinnery(k.dipSlip), chinnery(k.tensile)
	for i, v := range []*float64{&ux, &uy, &uz} {
		*v = (-u1*s[i] - u2*ds[i] + u3*t[i]) / (2 * math.Pi)
	}
	return
}

type okadaTerms struct{ cd, sd, q float64 }

const mu = 1 - 2*poisson // μ/(λ+μ)

func (k okadaTerms) at(xi, eta float64) (r, db, yb, atn float64) {
	q := k.q
	r = math.Sqrt(xi*xi + eta*eta + q*q)
	db = eta*k.sd - q*k.cd
	yb = eta*k.cd + q*k.sd
	if q != 0 {
		atn = math.Atan(xi * eta / (q * r))
	}
	return
}

func (k okadaTerms) i5(xi, eta, r, db float64) float64 {
	if xi == 0 {
		return 0
	}
	if k.cd > 1e-12 {
		x := math.Sqrt(xi*xi + k.q*k.q)
		return mu * 2 / k.cd * math.Atan((eta*(x+k.q*k.cd)+x*(r+x)*k.sd)/(xi*(r+x)*k.cd))
	}
	return -mu * xi * k.sd / (r + db)
}

func (k okadaTerms) i4(eta, r, db float64) float64 {
	if k.cd > 1e-12 {
		return mu / k.cd * (math.Log(r+db) - k.sd*math.Log(r+eta))
	}
	return -mu * k.q / (r + db)
}

func (k okadaTerms) i3(eta, r, db, yb float64) float64 {
	if k.cd > 1e-12 {
		return mu*(yb/(k.cd*(r+db))-math.Log(r+eta)) + k.sd/k.cd*k.i4(eta, r, db)
	}
	return mu / 2 * (eta/(r+db) + yb*k.q/((r+db)*(r+db)) - math.Log(r+eta))
}

func (k okadaTerms) i1(xi, eta, r, db float64) float64 {
	if k.cd > 1e-12 {
		return mu*(-xi/(k.cd*(r+db))) - k.sd/k.cd*k.i5(xi, eta, r, db)
	}
	return -mu / 2 * xi * k.q / ((r + db) * (r + db))
}

func (k okadaTerms) i2(eta, r, db, yb float64) float64 {
	return mu*(-math.Log(r+eta)) - k.i3(eta, r, db, yb)
}

func (k okadaTerms) strike(xi, eta float64) [3]float64 {
	r, db, yb, atn := k.at(xi, eta)
	q := k.q
	return [3]float64{
		xi*q/(r*(r+eta)) + atn + k.i1(xi, eta, r, db)*k.sd,
		yb*q/(r*(r+eta)) + q*k.cd/(r+eta) + k.i2(eta, r, db, yb)*k.sd,
		db*q/(r*(r+eta)) + q*k.sd/(r+eta) + k.i4(eta, r, db)*k.sd,
	}
}

func (k okadaTerms) dipSlip(xi, eta float64) [3]float64 {
	r, db, yb, atn := k.at(xi, eta)
	q := k.q
	return [3]float64{
		q/r - k.i3(eta, r, db, yb)*k.sd*k.cd,
		yb*q/(r*(r+xi)) + k.cd*atn - k.i1(xi, eta, r, db)*k.sd*k.cd,
		db*q/(r*(r+xi)) + k.sd*atn - k.i5(xi, eta, r, db)*k.sd*k.cd,
	}
}

func (k okadaTerms) tensile(xi, eta float64) [3]float64 {
	r, db, yb, atn := k.at(xi, eta)
	q := k.q
	return [3]float64{
		q*q/(r*(r+eta)) - k.i3(eta, r, db, yb)*k.sd*k.sd,
		-db*q/(r*(r+xi)) - k.sd*(xi*q/(r*(r+eta))-atn) - k.i1(xi, eta, r, db)*k.sd*k.sd,
		yb*q/(r*(r+xi)) + k.cd*(xi*q/(r*(r+eta))-atn) - k.i5(xi, eta, r, db)*k.sd*k.sd,
	}
}
