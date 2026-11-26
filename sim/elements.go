package sim

import "math"

type Elements struct {
	Mu          float64
	A           float64 // semi-major axis, m (negative when hyperbolic, +Inf when parabolic)
	E           float64 // eccentricity
	I           float64 // inclination, rad
	RAAN        float64 // longitude of ascending node Ω, rad
	ArgPe       float64 // argument of periapsis ω, rad
	TrueAnomaly float64 // ν, rad
	P           float64 // semi-latus rectum, m
}

// For circular orbits ω is 0 and ν holds the argument of latitude; for equatorial
// orbits Ω is 0 and ω (or ν, if also circular) is measured from +X.
const (
	circularEps   = 1e-9
	equatorialEps = 1e-11
)

func NewElements(mu, a, e, i, raan, argPe, nu float64) Elements {
	return Elements{Mu: mu, A: a, E: e, I: i, RAAN: raan, ArgPe: argPe, TrueAnomaly: nu, P: a * (1 - e*e)}
}

func StateToElements(mu float64, r, v Vec3) Elements {
	h := r.Cross(v)
	hn, rn := h.Norm(), r.Norm()
	n := Vec3{-h.Y, h.X, 0}
	nn := n.Norm()
	ev := r.Scale(v.Dot(v) - mu/rn).Sub(v.Scale(r.Dot(v))).Scale(1 / mu)
	e := ev.Norm()

	el := Elements{Mu: mu, E: e, P: hn * hn / mu, A: semiMajorAxis(mu, r, v)}
	el.I = clampedAcos(h.Z / hn)

	circular := e < circularEps
	equatorial := nn < equatorialEps*hn

	if !equatorial {
		el.RAAN = clampedAcos(n.X / nn)
		if n.Y < 0 {
			el.RAAN = 2*math.Pi - el.RAAN
		}
	}

	switch {
	case circular:
	case !equatorial:
		el.ArgPe = clampedAcos(n.Dot(ev) / (nn * e))
		if ev.Z < 0 {
			el.ArgPe = 2*math.Pi - el.ArgPe
		}
	default:
		el.ArgPe = math.Atan2(ev.Y, ev.X)
		if h.Z < 0 {
			el.ArgPe = -el.ArgPe
		}
		el.ArgPe = wrap2pi(el.ArgPe)
	}

	switch {
	case !circular:
		el.TrueAnomaly = clampedAcos(ev.Dot(r) / (e * rn))
		if r.Dot(v) < 0 {
			el.TrueAnomaly = 2*math.Pi - el.TrueAnomaly
		}
	case !equatorial:
		el.TrueAnomaly = clampedAcos(n.Dot(r) / (nn * rn))
		if r.Z < 0 {
			el.TrueAnomaly = 2*math.Pi - el.TrueAnomaly
		}
	default:
		el.TrueAnomaly = math.Atan2(r.Y, r.X)
		if h.Z < 0 {
			el.TrueAnomaly = -el.TrueAnomaly
		}
		el.TrueAnomaly = wrap2pi(el.TrueAnomaly)
	}
	return el
}

func semiMajorAxis(mu float64, r, v Vec3) float64 {
	energy := v.Dot(v)/2 - mu/r.Norm()
	if energy == 0 {
		return math.Inf(1)
	}
	return -mu / (2 * energy)
}

// State converts the elements back to position and velocity.
func (el Elements) State() (Vec3, Vec3) {
	sn, cn := math.Sincos(el.TrueAnomaly)
	rp := el.P / (1 + el.E*cn)
	vf := math.Sqrt(el.Mu / el.P)

	sO, cO := math.Sincos(el.RAAN)
	sw, cw := math.Sincos(el.ArgPe)
	si, ci := math.Sincos(el.I)
	rot := func(x, y float64) Vec3 {
		return Vec3{
			(cO*cw-sO*sw*ci)*x + (-cO*sw-sO*cw*ci)*y,
			(sO*cw+cO*sw*ci)*x + (-sO*sw+cO*cw*ci)*y,
			sw*si*x + cw*si*y,
		}
	}
	return rot(rp*cn, rp*sn), rot(-vf*sn, vf*(el.E+cn))
}

func (el Elements) Periapsis() float64 { return el.P / (1 + el.E) }

func (el Elements) Apoapsis() float64 {
	if el.E >= 1 {
		return math.Inf(1)
	}
	return el.P / (1 - el.E)
}

// TimeToApoapsis uses Kepler's equation to find the time until ν = π.
func (el Elements) TimeToApoapsis() float64 {
	if el.E >= 1 || el.A <= 0 {
		return math.Inf(1)
	}
	if el.E < circularEps {
		return 0
	}
	ea := 2 * math.Atan(math.Sqrt((1-el.E)/(1+el.E))*math.Tan(el.TrueAnomaly/2))
	m := wrap2pi(ea - el.E*math.Sin(ea))
	return wrap2pi(math.Pi-m) / math.Sqrt(el.Mu/(el.A*el.A*el.A))
}

// Period follows Kepler's third law, P = 2π√(a³/μ).
func (el Elements) Period() float64 {
	if el.E >= 1 || el.A <= 0 {
		return math.Inf(1)
	}
	return 2 * math.Pi * math.Sqrt(el.A*el.A*el.A/el.Mu)
}

// TimeToPeriapsis is the time until ν = 0, for ellipses and hyperbolas. It is
// negative on a hyperbola that has already passed periapsis.
func (el Elements) TimeToPeriapsis() float64 {
	if el.E < circularEps || el.A == 0 || !finite(el.A) {
		return 0
	}
	if el.E < 1 {
		ea := 2 * math.Atan(math.Sqrt((1-el.E)/(1+el.E))*math.Tan(el.TrueAnomaly/2))
		m := wrap2pi(ea - el.E*math.Sin(ea))
		return wrap2pi(-m) / math.Sqrt(el.Mu/(el.A*el.A*el.A))
	}
	nu := math.Remainder(el.TrueAnomaly, 2*math.Pi)
	x := math.Sqrt((el.E-1)/(el.E+1)) * math.Tan(nu/2)
	if math.Abs(x) >= 1 {
		return math.Inf(-int(math.Copysign(1, nu)))
	}
	f := 2 * math.Atanh(x)
	m := el.E*math.Sinh(f) - f
	return -m / math.Sqrt(el.Mu/(-el.A*el.A*el.A))
}
