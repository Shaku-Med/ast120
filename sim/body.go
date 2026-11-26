package sim

import "math"

const (
	G  = 6.674e-11 // m³·kg⁻¹·s⁻²
	G0 = 9.80665   // m·s⁻², standard gravity used for Isp
	AU = 1.496e11  // m

	AtmosphereCeiling = 140e3 // m, density treated as zero at and above this altitude
)

type Atmosphere struct {
	Rho0    float64 // surface density, kg·m⁻³
	H       float64 // scale height, m
	Ceiling float64 // m
}

// Density is the barometric model ρ₀·exp(−h/H). Safe to call on a nil atmosphere.
func (a *Atmosphere) Density(alt float64) float64 {
	if a == nil || alt >= a.Ceiling {
		return 0
	}
	return a.Rho0 * math.Exp(-math.Max(alt, 0)/a.H)
}

// Body ids are shared with the wire: telemetry reports the primary by id and a
// room votes on a destination by id.
const (
	SunID = iota
	EarthID
	MoonID
	MarsID
)

type Body struct {
	ID           int
	Name         string
	Mass         float64 // kg
	Mu           float64 // GM, m³·s⁻²
	Radius       float64 // m
	RotationRate float64 // sidereal, rad·s⁻¹ about +Z
	Atmosphere   *Atmosphere

	Parent      *Body
	OrbitRadius float64 // semi-major axis of the orbit about Parent, m
	OrbitEcc    float64 // eccentricity; the orbit lies in the XY plane
	OrbitArgPe  float64 // longitude of periapsis, rad
	OrbitPhase  float64 // mean longitude at t = 0, rad
	SOI         float64 // m
	Children    []*Body
}

// SOIRadius is the Laplace sphere of influence a·(m/M)^(2/5).
func SOIRadius(a, m, parentMass float64) float64 {
	return a * math.Pow(m/parentMass, 0.4)
}

func (b *Body) Altitude(r Vec3) float64 { return r.Norm() - b.Radius }

func (b *Body) InAtmosphere(r Vec3) bool {
	return b.Atmosphere != nil && b.Altitude(r) < b.Atmosphere.Ceiling
}

// SurfaceVelocity is the inertial velocity of the ground, and of the co-rotating air, at r.
func (b *Body) SurfaceVelocity(r Vec3) Vec3 {
	return Vec3{0, 0, b.RotationRate}.Cross(r)
}

// MeanMotion uses the two-body μ = G(M + m), which is what sets the Moon's real
// 27.3 day sidereal month; for the planets the body's own mass changes nothing visible.
func (b *Body) MeanMotion() float64 {
	if b.Parent == nil {
		return 0
	}
	a := b.OrbitRadius
	return math.Sqrt((b.Parent.Mu + b.Mu) / (a * a * a))
}

func (b *Body) SiderealPeriod() float64 {
	if n := b.MeanMotion(); n > 0 {
		return 2 * math.Pi / n
	}
	return math.Inf(1)
}

// StateAt returns the body's position and velocity relative to its parent at sim
// time t, from Kepler's equation on its fixed orbit.
func (b *Body) StateAt(t float64) (Vec3, Vec3) {
	if b.Parent == nil {
		return Vec3{}, Vec3{}
	}
	n, a, e := b.MeanMotion(), b.OrbitRadius, b.OrbitEcc
	if e == 0 {
		s, c := math.Sincos(b.OrbitPhase + n*t)
		return Vec3{a * c, a * s, 0}, Vec3{-a * n * s, a * n * c, 0}
	}
	ea := solveKepler(wrap2pi(b.OrbitPhase-b.OrbitArgPe+n*t), e)
	se, ce := math.Sincos(ea)
	q := math.Sqrt(1 - e*e)
	k := a * n / (1 - e*ce)
	r := rotZ(Vec3{a * (ce - e), a * q * se, 0}, b.OrbitArgPe)
	v := rotZ(Vec3{-k * se, k * q * ce, 0}, b.OrbitArgPe)
	return r, v
}

// solveKepler returns the eccentric anomaly E with E − e·sin E = m, for e < 1.
func solveKepler(m, e float64) float64 {
	ea := m
	if e > 0.8 {
		ea = math.Pi
	}
	for i := 0; i < 30; i++ {
		d := (ea - e*math.Sin(ea) - m) / (1 - e*math.Cos(ea))
		ea -= d
		if math.Abs(d) < 1e-13 {
			break
		}
	}
	return ea
}

// Longitude is the body's angle about +Z from its parent at time t.
func (b *Body) Longitude(t float64) float64 {
	r, _ := b.StateAt(t)
	return math.Atan2(r.Y, r.X)
}

// rootState is the body's position and velocity relative to the root of its tree.
func (b *Body) rootState(t float64) (Vec3, Vec3) {
	var r, v Vec3
	for c := b; c.Parent != nil; c = c.Parent {
		cr, cv := c.StateAt(t)
		r, v = r.Add(cr), v.Add(cv)
	}
	return r, v
}

// OffsetFrom is where b is, and how it moves, relative to frame at time t. Both
// must belong to the same system.
func (b *Body) OffsetFrom(frame *Body, t float64) (Vec3, Vec3) {
	if b == frame {
		return Vec3{}, Vec3{}
	}
	if b.Parent == frame {
		return b.StateAt(t)
	}
	br, bv := b.rootState(t)
	fr, fv := frame.rootState(t)
	return br.Sub(fr), bv.Sub(fv)
}

// clampToSurface keeps a vessel from passing through the ground. A vessel below
// the surface is put back on it, moving with the ground.
func (b *Body) clampToSurface(s State) (State, bool) {
	r := s.R.Norm()
	if r >= b.Radius || r == 0 {
		return s, false
	}
	s.R = s.R.Scale(b.Radius / r)
	s.V = b.SurfaceVelocity(s.R)
	return s, true
}

type System struct {
	Sun, Earth, Moon, Mars *Body
	Bodies                 []*Body // indexed by ID
}

// Body returns the body with that id, or nil.
func (s *System) Body(id int) *Body {
	if id < 0 || id >= len(s.Bodies) {
		return nil
	}
	return s.Bodies[id]
}

// NewSolarSystem builds the bodies from spec section 4.5. Rotation periods for the
// Moon and Mars are not in the spec and use their real sidereal values.
//
// The Moon flies its real semi-major axis and eccentricity (0.0549). It is kept in
// the equatorial plane: this sim's Earth has no axial tilt and every pad is on the
// equator, so the real 18 to 29 degree tilt would leave most transfer windows
// needing a plane change, which is out of scope.
func NewSolarSystem() *System {
	sun := &Body{ID: SunID, Name: "Sun", Mass: 1.989e30, Mu: 1.327e20, Radius: 6.957e8, SOI: math.Inf(1)}
	earth := &Body{
		ID: EarthID, Name: "Earth", Mass: 5.972e24, Mu: 3.986e14, Radius: 6.371e6,
		RotationRate: 2 * math.Pi / 86164,
		Atmosphere:   &Atmosphere{Rho0: 1.225, H: 8500, Ceiling: AtmosphereCeiling},
		OrbitRadius:  AU,
		// Epoch choice only: puts the Sun 35° above the eastern horizon at the pad at t = 0.
		OrbitPhase: 235 * math.Pi / 180,
	}
	moon := &Body{
		ID: MoonID, Name: "Moon", Mass: 7.342e22, Mu: G * 7.342e22, Radius: 1.737e6,
		RotationRate: 2 * math.Pi / 2360591,
		OrbitRadius:  3.844e8,
		OrbitEcc:     0.0549,
	}
	mars := &Body{
		ID: MarsID, Name: "Mars", Mass: 6.417e23, Mu: 4.283e13, Radius: 3.390e6,
		RotationRate: 2 * math.Pi / 88643,
		Atmosphere:   &Atmosphere{Rho0: 0.020, H: 11100, Ceiling: AtmosphereCeiling},
		OrbitRadius:  2.279e11,
	}
	attach(sun, earth)
	attach(earth, moon)
	attach(sun, mars)
	return &System{Sun: sun, Earth: earth, Moon: moon, Mars: mars, Bodies: []*Body{sun, earth, moon, mars}}
}

func attach(parent, child *Body) {
	child.Parent = parent
	child.SOI = SOIRadius(child.OrbitRadius, child.Mass, parent.Mass)
	parent.Children = append(parent.Children, child)
}

func CircularVelocity(mu, r float64) float64 { return math.Sqrt(mu / r) }
func EscapeVelocity(mu, r float64) float64   { return math.Sqrt(2 * mu / r) }
