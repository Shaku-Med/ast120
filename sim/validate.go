package sim

import "math"

// Check is one row of the analytic vs simulated comparison from spec section 4.6.
// The test suite asserts these, and cmd/validate prints them side by side.
type Check struct {
	Group    string
	Name     string
	Unit     string
	Expected float64
	Got      float64
	Tol      float64 // relative tolerance; ignored when Limit is set
	Limit    bool    // pass when Got <= Expected
}

func (c Check) RelErr() float64 {
	if c.Expected == 0 {
		return math.Abs(c.Got)
	}
	return math.Abs(c.Got-c.Expected) / math.Abs(c.Expected)
}

// Pass fails closed: a NaN anywhere is a failure.
func (c Check) Pass() bool {
	if c.Limit {
		return c.Got <= c.Expected
	}
	return c.RelErr() <= c.Tol
}

func Validate() []Check {
	sys := NewSolarSystem()
	var out []Check
	for _, f := range []func(*System) []Check{
		validateLEO, validateEscape, validateRocketEquation,
		validateLongOrbit, validateKepler, validateHohmann,
		validateMoon, validateLunar,
	} {
		out = append(out, f(sys)...)
	}
	return out
}

var probe = Craft{DryMass: 1}

func validateLEO(sys *System) []Check {
	const g = "Circular LEO velocity at 200 km"
	e := sys.Earth
	r := e.Radius + 200e3
	vc := CircularVelocity(e.Mu, r)
	s := State{R: Vec3{r, 0, 0}, V: Vec3{0, vc, 0}, M: 1}
	period := 2 * math.Pi * math.Sqrt(r*r*r/e.Mu)

	var path, maxDev float64
	for rem := period; rem > 0; {
		prev := s.V.Norm()
		var dt float64
		s, dt, _ = probe.Step(e, s, Control{}, rem)
		rem -= dt
		path += 0.5 * (prev + s.V.Norm()) * dt
		maxDev = math.Max(maxDev, math.Abs(s.R.Norm()-r))
	}
	return []Check{
		// The spec's 7784 assumes the 6378 km equatorial radius; with R = 6371 km the formula gives 7788.
		{g, "√(μ/r) vs spec table value", "m/s", 7784, vc, 1e-3, false},
		{g, "simulated mean speed over one orbit vs √(μ/r)", "m/s", vc, path / period, 1e-3, false},
		{g, "worst radius deviation over one orbit", "m", 100, maxDev, 0, true},
	}
}

// validateEscape fires a probe straight up at 0.9·v_esc with no drag, finds the
// simulated apex, and infers v_esc from energy conservation: v₀² = v_esc²(1 − R/r_max).
func validateEscape(sys *System) []Check {
	const g = "Earth escape velocity at surface"
	e := *sys.Earth
	e.Atmosphere = nil
	vesc := EscapeVelocity(e.Mu, e.Radius)
	v0 := 0.9 * vesc
	s := State{R: Vec3{e.Radius, 0, 0}, V: Vec3{v0, 0, 0}, M: 1}

	rmax := e.Radius
	for i := 0; i < 10_000_000 && s.R.Dot(s.V) > 0; i++ {
		s, _, _ = probe.Step(&e, s, Control{}, math.Inf(1))
		rmax = math.Max(rmax, s.R.Norm())
	}
	return []Check{
		{g, "√(2μ/R) vs spec table value", "m/s", 11186, vesc, 1e-3, false},
		{g, "inferred from simulated apex of a 0.9·v_esc shot", "m/s", vesc, v0 / math.Sqrt(1-e.Radius/rmax), 1e-3, false},
	}
}

func validateRocketEquation(_ *System) []Check {
	const g = "Simulated Δv in vacuum, no gravity"
	vacuum := &Body{Name: "vacuum"}
	craft := Craft{DryMass: 2000, Engine: Engine{Isp: 300, MassFlow: 50}}
	m0 := 10000.0
	s := State{R: Vec3{1e7, 0, 0}, M: m0}
	burn := (m0 - craft.DryMass) / craft.Engine.MassFlow
	s, _ = craft.Advance(vacuum, s, Control{Throttle: 1, Dir: Vec3{0, 1, 0}}, burn+1)

	want := craft.Engine.ExhaustVelocity() * math.Log(m0/craft.DryMass)
	return []Check{
		{g, "final speed vs v_e·ln(m₀/m_f)", "m/s", want, s.V.Norm(), 5e-3, false},
		{g, "final mass vs dry mass", "kg", craft.DryMass, s.M, 1e-9, false},
	}
}

func validateLongOrbit(sys *System) []Check {
	const g = "Circular orbit held for 100 orbits"
	e := sys.Earth
	r := e.Radius + 200e3
	s := State{R: Vec3{r, 0, 0}, V: Vec3{0, CircularVelocity(e.Mu, r), 0}, M: 1}
	a0 := semiMajorAxis(e.Mu, s.R, s.V)

	var drift float64
	for rem := 100 * 2 * math.Pi * math.Sqrt(r*r*r/e.Mu); rem > 0; {
		var dt float64
		s, dt, _ = probe.Step(e, s, Control{}, rem)
		rem -= dt
		drift = math.Max(drift, math.Abs(semiMajorAxis(e.Mu, s.R, s.V)-a0)/a0)
	}
	return []Check{{g, "worst semi-major axis drift", "%", 0.1, drift * 100, 0, true}}
}

// validateKepler flies a 200 × 35 786 km transfer orbit (e ≈ 0.73), which exercises
// the adaptive coast step hard at periapsis, and times periapsis passages.
func validateKepler(sys *System) []Check {
	const g = "Kepler check"
	e := sys.Earth
	rp, ra := e.Radius+200e3, e.Radius+35786e3
	a := (rp + ra) / 2
	s := State{R: Vec3{rp, 0, 0}, V: Vec3{0, math.Sqrt(e.Mu * (2/rp - 1/a)), 0}, M: 1}
	want := StateToElements(e.Mu, s.R, s.V).Period()

	const orbits = 3
	var t, last float64
	for n := 0; n < orbits && t < 10*orbits*want; {
		prev := s
		var dt float64
		s, dt, _ = probe.Step(e, s, Control{}, math.Inf(1))
		if prev.R.Y < 0 && s.R.Y >= 0 {
			last = t + dt*(-prev.R.Y)/(s.R.Y-prev.R.Y)
			n++
		}
		t += dt
	}
	return []Check{{g, "simulated period vs 2π√(a³/μ)", "s", want, last / orbits, 1e-3, false}}
}

// validateHohmann computes the Earth→Mars transfer, waits for the window, flies it
// in the Sun's frame and compares where it ends up against the analytic answer.
func validateHohmann(sys *System) []Check {
	const g = "Hohmann Earth→Mars"
	const day = 86400.0
	tr, wait, err := NextWindow(sys.Earth, sys.Mars, 0)
	if err != nil {
		return []Check{{g, err.Error(), "", 0, math.NaN(), 0, false}}
	}
	rE, vE := sys.Earth.StateAt(wait)
	s := State{R: rE, V: vE.Add(vE.Unit().Scale(tr.DV1)), M: 1}
	s, _ = probe.Advance(sys.Sun, s, Control{}, tr.Time)
	rM, vM := sys.Mars.StateAt(wait + tr.Time)

	return []Check{
		{g, "Δv₁ analytic vs spec", "m/s", 2940, tr.DV1, 5e-3, false},
		{g, "Δv₂ analytic vs spec", "m/s", 2650, tr.DV2, 5e-3, false},
		{g, "transfer time analytic vs spec", "days", 259, tr.Time / day, 5e-3, false},
		{g, "flown: arrival radius vs Mars orbit", "m", sys.Mars.OrbitRadius, s.R.Norm(), 1e-3, false},
		{g, "flown: speed relative to Mars vs analytic Δv₂", "m/s", tr.DV2, vM.Sub(s.V).Norm(), 5e-3, false},
		{g, "flown: miss distance vs Mars SOI", "m", sys.Mars.SOI, rM.Sub(s.R).Norm(), 0, true},
	}
}
