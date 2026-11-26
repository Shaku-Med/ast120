package sim

import "math"

type Stage struct {
	Name     string  `json:"name"`
	DryMass  float64 `json:"dryMass"`  // kg
	PropMass float64 `json:"propMass"` // kg
	Engine   Engine  `json:"engine"`
	Cd       float64 `json:"cd"`
	Diameter float64 `json:"diameter"` // m
	Length   float64 `json:"length"`   // m, used for rendering and stack geometry
	// Parallel stages are strap-on side boosters: they light with the stage after
	// them, burn alongside it and drop away first. Masses and mass flow are totals
	// for all Count boosters; Diameter and Length are per booster.
	Parallel bool `json:"parallel,omitempty"`
	Count    int  `json:"count,omitempty"`
}

type Preset struct {
	Name          string  `json:"name"`
	Description   string  `json:"description"`
	PayloadMass   float64 `json:"payloadMass"`
	PayloadLength float64 `json:"payloadLength"`
	Stages        []Stage `json:"stages"` // Stages[0] fires first
}

// Presets are the fixed vessels from spec section 10 (no in-game construction).
// Mass flows are sized for a liftoff thrust to weight of roughly 1.4 to 2.
func Presets() []Preset {
	return []Preset{
		{
			Name: "Kestrel", Description: "Two stage light launcher. The default ride to low Earth orbit.",
			PayloadMass: 300, PayloadLength: 4,
			Stages: []Stage{
				{Name: "Booster", DryMass: 4000, PropMass: 40000, Engine: Engine{Isp: 290, MassFlow: 274}, Cd: 0.3, Diameter: 2.4, Length: 22},
				{Name: "Upper", DryMass: 800, PropMass: 8000, Engine: Engine{Isp: 340, MassFlow: 24}, Cd: 0.3, Diameter: 2.4, Length: 7},
			},
		},
		{
			Name: "Heron", Description: "Single stage sounding rocket. Goes up, comes back down.",
			PayloadMass: 100, PayloadLength: 1.5,
			Stages: []Stage{
				{Name: "Motor", DryMass: 500, PropMass: 4500, Engine: Engine{Isp: 250, MassFlow: 40}, Cd: 0.3, Diameter: 0.8, Length: 9},
			},
		},
		{
			Name: "Harrier Heavy", Description: "Core stage with two strap-on side boosters that drop away first, then an upper stage.",
			PayloadMass: 8000, PayloadLength: 12,
			Stages: []Stage{
				{Name: "Side boosters", DryMass: 40000, PropMass: 760000, Engine: Engine{Isp: 285, MassFlow: 4400}, Cd: 0.3, Diameter: 3.7, Length: 42, Parallel: true, Count: 2},
				{Name: "Core", DryMass: 22000, PropMass: 380000, Engine: Engine{Isp: 285, MassFlow: 1500}, Cd: 0.3, Diameter: 3.7, Length: 42},
				{Name: "Upper", DryMass: 4000, PropMass: 100000, Engine: Engine{Isp: 345, MassFlow: 290}, Cd: 0.3, Diameter: 3.7, Length: 12},
			},
		},
		{
			Name: "Condor", Description: "Three stage heavy lifter with Δv to spare for Moon and Mars work later.",
			PayloadMass: 2000, PayloadLength: 7,
			Stages: []Stage{
				{Name: "Core", DryMass: 18000, PropMass: 300000, Engine: Engine{Isp: 285, MassFlow: 2018}, Cd: 0.3, Diameter: 4, Length: 40},
				{Name: "Second", DryMass: 4000, PropMass: 70000, Engine: Engine{Isp: 330, MassFlow: 280}, Cd: 0.3, Diameter: 4, Length: 14},
				{Name: "Third", DryMass: 1500, PropMass: 15000, Engine: Engine{Isp: 345, MassFlow: 35.5}, Cd: 0.3, Diameter: 3, Length: 7},
			},
		},
	}
}

type Vessel struct {
	Preset Preset
	Active int       // index of the stage currently firing
	Prop   []float64 // propellant left per stage, kg
}

func NewVessel(p Preset) *Vessel {
	v := &Vessel{Preset: p, Prop: make([]float64, len(p.Stages))}
	for i, s := range p.Stages {
		v.Prop[i] = s.PropMass
	}
	return v
}

func (v *Vessel) ActiveStage() Stage { return v.Preset.Stages[v.Active] }
func (v *Vessel) CanStage() bool     { return v.Active < len(v.Preset.Stages)-1 }

// boosting reports whether side boosters are attached and the core burns with them.
func (v *Vessel) boosting() bool { return v.ActiveStage().Parallel && v.CanStage() }

func (v *Vessel) Mass() float64 {
	m := v.Preset.PayloadMass
	for i := v.Active; i < len(v.Preset.Stages); i++ {
		m += v.Preset.Stages[i].DryMass + v.Prop[i]
	}
	return m
}

// StackLength is the height of everything still attached, payload included.
// Side boosters stand beside the core, so they add no height.
func (v *Vessel) StackLength() float64 {
	l := v.Preset.PayloadLength
	for i := v.Active; i < len(v.Preset.Stages); i++ {
		if !v.Preset.Stages[i].Parallel {
			l += v.Preset.Stages[i].Length
		}
	}
	return l
}

// combined is one engine equivalent to two burning together: the mass flows add,
// and the exhaust velocity is the flow weighted mean, so thrust adds exactly.
func combined(a, b Engine) Engine {
	mdot := a.MassFlow + b.MassFlow
	if mdot <= 0 {
		return Engine{}
	}
	return Engine{Isp: (a.MassFlow*a.Isp + b.MassFlow*b.Isp) / mdot, MassFlow: mdot}
}

// Engine is what is firing right now: the active stage, plus the core while side
// boosters are attached.
func (v *Vessel) Engine() Engine {
	if v.boosting() {
		return combined(v.ActiveStage().Engine, v.Preset.Stages[v.Active+1].Engine)
	}
	return v.ActiveStage().Engine
}

// coreShare is the fraction of the burning mass flow that comes from the core
// while boosters are attached.
func (v *Vessel) coreShare() float64 {
	b, c := v.ActiveStage().Engine.MassFlow, v.Preset.Stages[v.Active+1].Engine.MassFlow
	if b+c <= 0 {
		return 0
	}
	return c / (b + c)
}

// Craft is the current configuration as the integrator sees it. Its dry mass is
// everything that will be left when the active propellant runs out. With side
// boosters that moment is booster burnout, and by then the core has burned its
// share alongside, so that share is counted as consumable too.
func (v *Vessel) Craft() Craft {
	st := v.ActiveStage()
	r := st.Diameter / 2
	area := math.Pi * r * r
	consumable := v.Prop[v.Active]
	if v.boosting() {
		core := v.Preset.Stages[v.Active+1]
		rc := core.Diameter / 2
		area = math.Pi * (rc*rc + float64(max(st.Count, 1))*r*r)
		if st.Engine.MassFlow > 0 {
			consumable += math.Min(v.Prop[v.Active+1], core.Engine.MassFlow*v.Prop[v.Active]/st.Engine.MassFlow)
		}
	}
	return Craft{DryMass: v.Mass() - consumable, Engine: v.Engine(), Cd: st.Cd, Area: area}
}

// Burn removes used kg of propellant from the tanks that fed the engines.
func (v *Vessel) Burn(used float64) {
	if !(used > 0) {
		return
	}
	a := v.Active
	if v.boosting() {
		core := used * v.coreShare()
		v.Prop[a+1] = math.Max(0, v.Prop[a+1]-core)
		used -= core
	}
	v.Prop[a] = math.Max(0, v.Prop[a]-used)
}

// Separate drops the active stage and returns it with its total mass at separation.
func (v *Vessel) Separate() (Stage, float64, bool) {
	if !v.CanStage() {
		return Stage{}, 0, false
	}
	st := v.ActiveStage()
	m := st.DryMass + v.Prop[v.Active]
	v.Prop[v.Active] = 0
	v.Active++
	return st, m, true
}

// DeltaV is the ideal Δv left across all remaining stages, from the rocket
// equation. While side boosters are attached, the first leg burns booster and
// core together until the boosters run dry.
func (v *Vessel) DeltaV() float64 {
	var dv float64
	m := v.Mass()
	prop := append([]float64(nil), v.Prop...)
	stages := v.Preset.Stages
	for i := v.Active; i < len(stages); i++ {
		st := stages[i]
		if st.Parallel && i+1 < len(stages) {
			core := stages[i+1]
			burn := prop[i]
			if st.Engine.MassFlow > 0 {
				c := math.Min(prop[i+1], core.Engine.MassFlow*prop[i]/st.Engine.MassFlow)
				prop[i+1] -= c
				burn += c
			}
			if burn > 0 {
				dv += combined(st.Engine, core.Engine).ExhaustVelocity() * math.Log(m/(m-burn))
			}
			m -= burn + st.DryMass
			continue
		}
		end := m - prop[i]
		if prop[i] > 0 {
			dv += st.Engine.ExhaustVelocity() * math.Log(m/end)
		}
		m = end - st.DryMass
	}
	return dv
}
