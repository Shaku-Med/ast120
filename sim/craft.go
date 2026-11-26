package sim

import "math"

// State is a vessel relative to its current primary's centre, in a non-rotating frame.
type State struct {
	R, V Vec3
	M    float64 // total mass, kg
}

type Engine struct {
	Isp      float64 `json:"isp"`      // s
	MassFlow float64 `json:"massFlow"` // kg·s⁻¹ at full throttle
}

func (e Engine) ExhaustVelocity() float64        { return e.Isp * G0 }
func (e Engine) Thrust(throttle float64) float64 { return e.MassFlow * throttle * e.ExhaustVelocity() }

type Craft struct {
	DryMass float64 // kg
	Engine  Engine
	Cd      float64
	Area    float64 // drag reference area, m²
}

type Control struct {
	Throttle float64 // 0..1
	Dir      Vec3    // thrust direction, inertial frame, any length
}

// sanitize clamps throttle and drops thrust entirely if the direction is unusable,
// so malformed client input can never put NaN into the state.
func (c Control) sanitize() Control {
	n := c.Dir.Norm()
	if !finite(c.Throttle) || !finite(n) || n == 0 {
		return Control{}
	}
	return Control{Throttle: math.Min(math.Max(c.Throttle, 0), 1), Dir: c.Dir.Scale(1 / n)}
}

// accel sums gravity, thrust and drag. Mass flow is not gated on remaining
// propellant here; powered() splits the step at burnout instead.
func (c *Craft) accel(b *Body, s State, ctl Control) (Vec3, float64) {
	a := gravity(b.Mu, s.R)
	var mdot float64
	if ctl.Throttle > 0 {
		mdot = c.Engine.MassFlow * ctl.Throttle
		a = a.Add(ctl.Dir.Scale(mdot * c.Engine.ExhaustVelocity() / s.M))
	}
	if rho := b.Atmosphere.Density(b.Altitude(s.R)); rho > 0 {
		vrel := s.V.Sub(b.SurfaceVelocity(s.R))
		a = a.Add(vrel.Scale(-0.5 * rho * vrel.Norm() * c.Cd * c.Area / s.M))
	}
	return a, -mdot
}

func gravity(mu float64, r Vec3) Vec3 {
	n := r.Norm()
	if n == 0 {
		return Vec3{}
	}
	return r.Scale(-mu / (n * n * n))
}

func (c *Craft) DeltaV(m float64) float64 {
	if c.DryMass <= 0 || m <= c.DryMass {
		return 0
	}
	return c.Engine.ExhaustVelocity() * math.Log(m/c.DryMass)
}

func (c *Craft) TWR(b *Body, s State, throttle float64) float64 {
	r := s.R.Norm()
	return c.Engine.Thrust(throttle) / (s.M * b.Mu / (r * r))
}

func DynamicPressure(b *Body, s State) float64 {
	v := s.V.Sub(b.SurfaceVelocity(s.R)).Norm()
	return 0.5 * b.Atmosphere.Density(b.Altitude(s.R)) * v * v
}
