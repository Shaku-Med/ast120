package sim

import "math"

const (
	PoweredStep   = 1.0 / 50 // s, fixed RK4 step during burns and atmospheric flight
	StepsPerOrbit = 4000     // coasting resolution, per local dynamical period
	MaxCoastStep  = 3600.0   // s
)

// CoastStep scales with the local dynamical time √(r³/μ), so it shrinks
// automatically near periapsis.
func CoastStep(mu, r float64) float64 {
	if mu <= 0 {
		return MaxCoastStep
	}
	return math.Min(2*math.Pi/StepsPerOrbit*math.Sqrt(r*r*r/mu), MaxCoastStep)
}

// VerletStep is one kick-drift-kick step under point-mass gravity only.
func VerletStep(mu float64, r, v Vec3, dt float64) (Vec3, Vec3) {
	vh := v.Add(gravity(mu, r).Scale(dt / 2))
	r = r.Add(vh.Scale(dt))
	return r, vh.Add(gravity(mu, r).Scale(dt / 2))
}

type deriv struct {
	v, a Vec3
	m    float64
}

func (c *Craft) rk4(b *Body, s State, ctl Control, dt float64) State {
	f := func(s State) deriv {
		a, m := c.accel(b, s, ctl)
		return deriv{s.V, a, m}
	}
	at := func(k deriv, h float64) State {
		return State{s.R.Add(k.v.Scale(h)), s.V.Add(k.a.Scale(h)), s.M + k.m*h}
	}
	k1 := f(s)
	k2 := f(at(k1, dt/2))
	k3 := f(at(k2, dt/2))
	k4 := f(at(k3, dt))
	sum := func(a, b, c, d Vec3) Vec3 { return a.Add(b.Scale(2)).Add(c.Scale(2)).Add(d).Scale(dt / 6) }
	return State{
		R: s.R.Add(sum(k1.v, k2.v, k3.v, k4.v)),
		V: s.V.Add(sum(k1.a, k2.a, k3.a, k4.a)),
		M: s.M + (k1.m+2*k2.m+2*k3.m+k4.m)*dt/6,
	}
}

// powered integrates with RK4, splitting the step at the exact burnout time so
// mass never drops below dry mass.
func (c *Craft) powered(b *Body, s State, ctl Control, dt float64) State {
	if ctl.Throttle > 0 {
		prop := s.M - c.DryMass
		burn := prop / (c.Engine.MassFlow * ctl.Throttle)
		switch {
		case prop <= 0:
			ctl.Throttle = 0
		case burn < dt:
			s = c.rk4(b, s, ctl, burn)
			s.M = c.DryMass
			ctl.Throttle = 0
			dt -= burn
		}
	}
	return c.rk4(b, s, ctl, dt)
}

// Step advances one integrator step of at most maxDt seconds. RK4 at 50 Hz while
// the engine is lit or the vessel is in atmosphere, adaptive Verlet otherwise.
// It reports the step actually taken and whether the vessel touched the ground.
func (c *Craft) Step(b *Body, s State, ctl Control, maxDt float64) (State, float64, bool) {
	if !(maxDt > 0) || !(s.M > 0) || !finite(s.M) {
		return s, 0, false
	}
	ctl = ctl.sanitize()
	var dt float64
	if (ctl.Throttle > 0 && s.M > c.DryMass) || b.InAtmosphere(s.R) {
		dt = math.Min(PoweredStep, maxDt)
		s = c.powered(b, s, ctl, dt)
	} else {
		dt = math.Min(CoastStep(b.Mu, s.R.Norm()), maxDt)
		s.R, s.V = VerletStep(b.Mu, s.R, s.V, dt)
	}
	s, hit := b.clampToSurface(s)
	return s, dt, hit
}

// Advance runs Step until exactly duration seconds have elapsed.
func (c *Craft) Advance(b *Body, s State, ctl Control, duration float64) (State, bool) {
	var hit bool
	if !finite(duration) {
		return s, false
	}
	for rem := duration; rem > 0; {
		var dt float64
		var h bool
		s, dt, h = c.Step(b, s, ctl, rem)
		if dt == 0 {
			break
		}
		hit = hit || h
		rem -= dt
	}
	return s, hit
}
