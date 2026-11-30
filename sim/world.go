package sim

import (
	"fmt"
	"math"
)

// World holds the adjustable parameters of spec section 8. They change the home
// planet and the vessel; everything else still comes out of the same integrator.
type World struct {
	Gravity     float64 `json:"gravity"`     // surface gravity, m·s⁻²
	Rho0        float64 `json:"rho0"`        // surface air density, kg·m⁻³
	ScaleHeight float64 `json:"scaleHeight"` // m
	Isp         float64 `json:"isp"`         // s, reference engine; every stage scales by Isp / StockIsp
	Cd          float64 `json:"cd"`          // drag coefficient for every stage
	Radius      float64 `json:"radius"`      // planet radius, m
}

// StockIsp is the reference the Isp slider is measured against: at 300 s every
// stage keeps its own catalogue value.
const StockIsp = 300.0

type paramRange struct{ lo, hi float64 }

// WorldRanges are the limits from spec section 8, except gravity, which stops
// just above zero so μ, and with it every orbital element, stays defined.
var WorldRanges = map[string]paramRange{
	"gravity":     {0.1, 30},
	"rho0":        {0, 10},
	"scaleHeight": {1000, 30000},
	"isp":         {100, 450},
	"cd":          {0.05, 2},
	"radius":      {1e6, 2e7},
}

// DefaultWorld is real Earth. Its gravity is μ/R² from the spec constants, so the
// default world flies exactly like the validated one.
func DefaultWorld() World {
	e := NewSolarSystem().Earth
	return World{
		Gravity:     e.Mu / (e.Radius * e.Radius),
		Rho0:        e.Atmosphere.Rho0,
		ScaleHeight: e.Atmosphere.H,
		Isp:         StockIsp,
		Cd:          0.3,
		Radius:      e.Radius,
	}
}

// Check rejects any value that is not a finite number inside its range.
func (w World) Check() error {
	for name, v := range map[string]float64{
		"gravity": w.Gravity, "rho0": w.Rho0, "scaleHeight": w.ScaleHeight,
		"isp": w.Isp, "cd": w.Cd, "radius": w.Radius,
	} {
		r := WorldRanges[name]
		if !finite(v) || v < r.lo || v > r.hi {
			return fmt.Errorf("%s must be between %g and %g", name, r.lo, r.hi)
		}
	}
	return nil
}

// NewSolarSystemWith builds the solar system with the home planet changed. μ is
// g·R², mass scales with it, and the spheres of influence are recomputed.
func NewSolarSystemWith(w World) (*System, error) {
	if err := w.Check(); err != nil {
		return nil, err
	}
	s := NewSolarSystem()
	e := s.Earth
	mu := w.Gravity * w.Radius * w.Radius
	e.Mass *= mu / e.Mu
	e.Mu, e.Radius = mu, w.Radius
	e.Atmosphere = &Atmosphere{Rho0: w.Rho0, H: w.ScaleHeight, Ceiling: AtmosphereCeiling}
	e.SOI = SOIRadius(e.OrbitRadius, e.Mass, s.Sun.Mass)
	for _, c := range e.Children {
		c.SOI = SOIRadius(c.OrbitRadius, c.Mass, e.Mass)
	}
	return s, nil
}

// Apply returns a copy of p with the world's engine and drag settings.
func (w World) Apply(p Preset) Preset {
	k := w.Isp / StockIsp
	stages := make([]Stage, len(p.Stages))
	for i, st := range p.Stages {
		st.Engine.Isp *= k
		st.Cd = w.Cd
		stages[i] = st
	}
	p.Stages = stages
	return p
}

// Report sums up a flight for the results panel: what the tanks held, where the
// Δv went, and where the vessel ended up.
type Report struct {
	Phase        Phase   `json:"phase"`
	MET          float64 `json:"met"`
	DeltaVBudget float64 `json:"deltaVBudget"`
	DeltaVSpent  float64 `json:"deltaVSpent"`
	DragLoss     float64 `json:"dragLoss"`
	GravityLoss  float64 `json:"gravityLoss"`
	MaxAltitude  float64 `json:"maxAltitude"`
	MaxQ         float64 `json:"maxQ"`
	OrbitalSpeed float64 `json:"orbitalSpeed"`
	Apoapsis     float64 `json:"apoapsis"`
	Periapsis    float64 `json:"periapsis"`
	InOrbit      bool    `json:"inOrbit"`
	ImpactSpeed  float64 `json:"impactSpeed"`
}

func (f *Flight) Report() Report {
	b, s := f.Body, f.State
	el := StateToElements(b.Mu, s.R, s.V)
	r := Report{
		Phase:        f.Phase,
		DeltaVBudget: f.dvAtLaunch,
		DragLoss:     f.dragLoss,
		GravityLoss:  f.gravityLoss,
		MaxAltitude:  f.maxAltitude,
		MaxQ:         f.peakQ,
		OrbitalSpeed: s.V.Norm(),
		Apoapsis:     el.Apoapsis() - b.Radius,
		Periapsis:    el.Periapsis() - b.Radius,
		ImpactSpeed:  f.impactSpeed,
	}
	if f.Phase == Prelaunch || f.Phase == Countdown {
		r.DeltaVBudget = f.Vessel.DeltaV()
	} else {
		r.MET = f.Clock.Now() - f.launchTime
		r.DeltaVSpent = math.Max(0, f.dvAtLaunch-f.Vessel.DeltaV())
	}
	ceiling := 0.0
	if b.Atmosphere != nil && b.Atmosphere.Rho0 > 0 {
		ceiling = b.Atmosphere.Ceiling
	}
	r.InOrbit = f.Phase == Flying && el.E < 1 && r.Periapsis > ceiling
	if !finite(r.Apoapsis) {
		r.Apoapsis = -1 // escape trajectory; JSON cannot carry Inf
	}
	if !finite(r.Periapsis) {
		r.Periapsis = 0
	}
	return r
}

// trackLosses adds one step of drag and gravity loss. Drag always costs speed;
// gravity only counts while the engine burns, since a coast trades speed for
// height and gets it back.
func (f *Flight) trackLosses(craft Craft, burning bool, h float64) {
	b, s := f.Body, f.State
	alt := b.Altitude(s.R)
	f.maxAltitude = math.Max(f.maxAltitude, alt)
	if s.M <= 0 {
		return
	}
	if rho := b.Atmosphere.Density(alt); rho > 0 {
		v := s.V.Sub(b.SurfaceVelocity(s.R)).Norm()
		f.dragLoss += 0.5 * rho * v * v * craft.Cd * craft.Area / s.M * h
	}
	if burning && f.lifted {
		r := s.R.Norm()
		if v := s.V.Norm(); v > 0 && r > 0 {
			f.gravityLoss += b.Mu / (r * r) * s.V.Dot(s.R) / (v * r) * h
		}
	}
}
