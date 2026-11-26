package sim

import (
	"errors"
	"math"
)

type Transfer struct {
	DV1, DV2   float64 // m/s, signed (negative means retrograde, for inward transfers)
	Time       float64 // s
	PhaseAngle float64 // rad, how far the target must lead the departure body at the burn
}

func Hohmann(mu, r1, r2 float64) Transfer {
	s := r1 + r2
	t := math.Pi * math.Sqrt(s*s*s/(8*mu))
	return Transfer{
		DV1:        math.Sqrt(mu/r1) * (math.Sqrt(2*r2/s) - 1),
		DV2:        math.Sqrt(mu/r2) * (1 - math.Sqrt(2*r1/s)),
		Time:       t,
		PhaseAngle: wrap2pi(math.Pi - math.Sqrt(mu/(r2*r2*r2))*t),
	}
}

// PhaseAngle is the angle from `from` to `to` measured counter-clockwise about +Z, in [0, 2π).
func PhaseAngle(from, to Vec3) float64 {
	return wrap2pi(math.Atan2(from.Cross(to).Z, from.Dot(to)))
}

// TimeToPhase is how long until the phase angle reaches target, given the mean
// motions of the departure and target bodies. The answer is within one synodic period.
func TimeToPhase(current, target, wFrom, wTo float64) float64 {
	rel := wTo - wFrom
	if rel == 0 {
		return math.Inf(1)
	}
	synodic := 2 * math.Pi / math.Abs(rel)
	d := math.Mod((target-current)/rel, synodic)
	if d < 0 {
		d += synodic
	}
	return d
}

var ErrNoCommonParent = errors.New("sim: transfer bodies must orbit the same parent")

// NextWindow returns the Hohmann transfer between two sibling bodies and the wait
// from sim time t until its departure window opens. This drives the UI countdown.
func NextWindow(from, to *Body, t float64) (Transfer, float64, error) {
	if from.Parent == nil || from.Parent != to.Parent || from == to {
		return Transfer{}, 0, ErrNoCommonParent
	}
	tr := Hohmann(from.Parent.Mu, from.OrbitRadius, to.OrbitRadius)
	rf, _ := from.StateAt(t)
	rt, _ := to.StateAt(t)
	return tr, TimeToPhase(PhaseAngle(rf, rt), tr.PhaseAngle, from.MeanMotion(), to.MeanMotion()), nil
}

// Transition applies patched conics: if the vessel has left its primary's SOI it is
// re-expressed relative to the parent, and if it has entered a child's SOI it is
// re-expressed relative to that child. At most one hop per call.
func Transition(primary *Body, s State, t float64) (*Body, State) {
	if primary.Parent != nil && s.R.Norm() > primary.SOI {
		r, v := primary.StateAt(t)
		s.R, s.V = s.R.Add(r), s.V.Add(v)
		return primary.Parent, s
	}
	for _, c := range primary.Children {
		r, v := c.StateAt(t)
		if s.R.Sub(r).Norm() < c.SOI {
			s.R, s.V = s.R.Sub(r), s.V.Sub(v)
			return c, s
		}
	}
	return primary, s
}

// IsDestination reports whether a room may vote for that body. Mars waits on the
// interplanetary leg, so only the Moon is open for now.
func IsDestination(id int) bool { return id == MoonID }

// TransferPeriAlt is the closest approach the planner aims for at the target, above its surface.
const TransferPeriAlt = 100e3 // m

var ErrNoParkingOrbit = errors.New("sim: transfers leave from a closed, near circular, prograde parking orbit")

// Plan is a Hohmann transfer from the vessel's parking orbit to a moon of its
// primary, with the wait until the departure burn. PlanTransfer is cheap enough
// to run every frame; Refined does the expensive aiming once, before the burn.
type Plan struct {
	Primary   *Body
	Target    *Body
	Hohmann   Transfer // r1 → the target's distance at arrival, spec 4.7
	R1, R2    float64  // parking orbit semi-major axis, target distance at arrival
	Aim       float64  // apoapsis the burn aims for: R2 offset so the vessel passes the target at TransferPeriAlt
	AimDV     float64  // Δv to reach Aim from a circular R1 orbit
	BurnAt    Vec3     // where the impulsive burn happens, relative to Primary
	BurnT     float64  // sim time of the impulsive burn
	Phase     float64  // angle from the vessel to the target now, counter-clockwise, rad
	PhaseWant float64  // the same angle at the burn: π minus how far the target moves during the transfer
	Wait      float64  // s until the (impulsive) burn point
	Synodic   float64  // s between windows
	Refine    bool     // Aim, Arrival and ArriveAt come from the patched conic prediction
	Arrival   Encounter
	ArriveAt  float64 // sim time of closest approach, NaN until refined
}

// PlanTransfer finds the next departure from s, the vessel's state relative to
// primary at time t, to target. It works from the target's true position at
// arrival, so an eccentric orbit like the Moon's is handled exactly.
func PlanTransfer(primary, target *Body, s State, t float64) (Plan, error) {
	if target == nil || target.Parent != primary {
		return Plan{}, ErrNoCommonParent
	}
	mu := primary.Mu
	el := StateToElements(mu, s.R, s.V)
	floor := primary.Radius
	if primary.Atmosphere != nil {
		floor += primary.Atmosphere.Ceiling
	}
	if !(el.E < 0.2) || el.I > math.Pi/2 || el.Periapsis() < floor || el.Apoapsis() > target.OrbitRadius/2 {
		return Plan{}, ErrNoParkingOrbit
	}

	r1 := el.A
	nv := math.Sqrt(mu / (r1 * r1 * r1))
	nt := target.MeanMotion()
	thetaV := math.Atan2(s.R.Y, s.R.X)
	rp := target.Radius + TransferPeriAlt

	// arrive returns the transfer time and aim radius for a burn after a wait of w,
	// iterating on the target's distance at arrival.
	arrive := func(w float64) (tt, r2, aim float64) {
		r2 = target.OrbitRadius
		for i := 0; i < 4; i++ {
			aim = r2 - flybyOffset(mu, r1, r2, target, rp)
			sum := r1 + aim
			tt = math.Pi * math.Sqrt(sum*sum*sum/(8*mu))
			r, _ := target.StateAt(t + w + tt)
			r2 = r.Norm()
		}
		return
	}
	miss := func(w float64) float64 {
		tt, _, _ := arrive(w)
		return math.Remainder(target.Longitude(t+w+tt)-(thetaV+nv*w+math.Pi), 2*math.Pi)
	}

	synodic := 2 * math.Pi / math.Abs(nv-nt)
	const scan = 48
	step := synodic / scan
	lo, glo := 0.0, miss(0)
	found := false
	for k := 1; k <= scan+1; k++ {
		hi := float64(k) * step
		ghi := miss(hi)
		// The miss angle falls steadily; a rise is the ±π wrap, not a window.
		if glo >= 0 && ghi < 0 && glo-ghi < math.Pi {
			for i := 0; i < 40; i++ {
				mid := (lo + hi) / 2
				if miss(mid) >= 0 {
					lo = mid
				} else {
					hi = mid
				}
			}
			lo, found = (lo+hi)/2, true
			break
		}
		lo, glo = hi, ghi
	}
	if !found {
		return Plan{}, ErrNoParkingOrbit
	}

	tt, r2, aim := arrive(lo)
	rt, _ := target.StateAt(t)
	return Plan{
		Primary:   primary,
		BurnAt:    rotZ(Vec3{r1, 0, 0}, thetaV+nv*lo),
		BurnT:     t + lo,
		ArriveAt:  math.NaN(),
		Target:    target,
		Hohmann:   Hohmann(mu, r1, r2),
		R1:        r1,
		R2:        r2,
		Aim:       aim,
		AimDV:     Hohmann(mu, r1, aim).DV1,
		Phase:     PhaseAngle(s.R, rt),
		PhaseWant: wrap2pi(math.Pi - math.Remainder(target.Longitude(t+lo+tt)-target.Longitude(t+lo), 2*math.Pi)),
		Wait:      lo,
		Synodic:   synodic,
	}, nil
}

// Refined bisects the aim apoapsis against the patched conic prediction so the
// pass is prograde at TransferPeriAlt, and predicts the arrival. It costs a few
// milliseconds, so the autopilot calls it once, when the burn starts.
func (p Plan) Refined() Plan {
	if p.Refine || p.Target == nil || p.Primary == nil {
		return p
	}
	mu := p.Primary.Mu
	if aim, ok := refineAim(mu, p.Target, p.BurnAt, p.BurnT, p.Aim, p.Target.Radius+TransferPeriAlt); ok {
		p.Aim = aim
		p.AimDV = Hohmann(mu, p.R1, aim).DV1
	}
	r, v := departure(mu, p.BurnAt, p.Aim)
	p.Arrival = PredictEncounter(mu, p.Target, r, v, p.BurnT)
	p.ArriveAt = p.Arrival.T
	if p.Arrival.Entered {
		p.ArriveAt += p.Arrival.Rel.TimeToPeriapsis()
	}
	p.Refine = true
	return p
}

// Encounter is where an unpowered transfer meets the target's sphere of influence.
type Encounter struct {
	Entered bool
	T       float64  // sim time of the crossing
	Rel     Elements // conic relative to the target from the crossing on
}

// SignedPeriapsis is the periapsis radius, negative for a retrograde pass and
// for a miss the radius of closest approach. It is continuous through a
// head-on hit, which is what makes it bisectable.
func (e Encounter) SignedPeriapsis() float64 {
	rp := e.Rel.Periapsis()
	if e.Rel.I > math.Pi/2 {
		return -rp
	}
	return rp
}

// PredictEncounter follows the unpowered conic from (r, v) relative to the
// target's parent at time t0 to the target's sphere of influence. This is exactly
// what the integrator flies under patched conics, so a flight can check it.
func PredictEncounter(mu float64, target *Body, r, v Vec3, t0 float64) Encounter {
	el := StateToElements(mu, r, v)
	if !(el.E < 1) || !(el.A > 0) {
		return Encounter{Rel: Elements{P: math.Inf(1)}}
	}
	n := math.Sqrt(mu / (el.A * el.A * el.A))
	ea0 := 2 * math.Atan(math.Sqrt((1-el.E)/(1+el.E))*math.Tan(el.TrueAnomaly/2))
	m0 := ea0 - el.E*math.Sin(ea0)
	at := func(tau float64) (Vec3, Vec3) {
		ea := solveKepler(wrap2pi(m0+n*tau), el.E)
		el.TrueAnomaly = 2 * math.Atan2(math.Sqrt(1+el.E)*math.Sin(ea/2), math.Sqrt(1-el.E)*math.Cos(ea/2))
		r, v := el.State()
		rt, vt := target.StateAt(t0 + tau)
		return r.Sub(rt), v.Sub(vt)
	}
	dist := func(tau float64) float64 { r, _ := at(tau); return r.Norm() }

	const samples = 160
	horizon := el.TimeToApoapsis() + 0.4*math.Pi/n
	best, bestTau := math.Inf(1), 0.0
	prev := 0.0
	for k := 1; k <= samples; k++ {
		tau := horizon * float64(k) / samples
		d := dist(tau)
		if d < target.SOI {
			lo, hi := prev, tau
			for i := 0; i < 50; i++ {
				if mid := (lo + hi) / 2; dist(mid) < target.SOI {
					hi = mid
				} else {
					lo = mid
				}
			}
			r, v := at(hi)
			return Encounter{Entered: true, T: t0 + hi, Rel: StateToElements(target.Mu, r, v)}
		}
		if d < best {
			best, bestTau = d, tau
		}
		prev = tau
	}
	r, v = at(bestTau)
	rel := StateToElements(target.Mu, r, v)
	rel.P, rel.E = best, 0 // closest approach stands in for the periapsis on a miss
	return Encounter{T: t0 + bestTau, Rel: rel}
}

// departure is the state just after an impulsive tangential burn at burnAt that
// puts the apoapsis at aim.
func departure(mu float64, burnAt Vec3, aim float64) (Vec3, Vec3) {
	r1 := burnAt.Norm()
	v := math.Sqrt(mu * (2/r1 - 2/(r1+aim)))
	return burnAt, Vec3{0, 0, 1}.Cross(burnAt).Unit().Scale(v)
}

// refineAim bisects the apoapsis so the predicted pass is prograde at rp.
func refineAim(mu float64, target *Body, burnAt Vec3, tb, guess, rp float64) (float64, bool) {
	miss := func(aim float64) float64 {
		r, v := departure(mu, burnAt, aim)
		return PredictEncounter(mu, target, r, v, tb).SignedPeriapsis() - rp
	}
	span := 0.25 * target.SOI
	lo, hi := guess-span, guess+span
	if !(miss(lo) > 0 && miss(hi) < 0) {
		return guess, false
	}
	for i := 0; i < 40; i++ {
		mid := (lo + hi) / 2
		if miss(mid) > 0 {
			lo = mid
		} else {
			hi = mid
		}
	}
	return (lo + hi) / 2, true
}

// Retarget is the end-of-burn correction. A finite burn spreads the departure
// over minutes of arc, so instead of the impulsive plan's apoapsis it works out,
// from the vessel's actual state, how much more prograde Δv puts the predicted
// pass at rp, and returns the apoapsis that gives.
func Retarget(mu float64, target *Body, s State, t, rp float64) (float64, bool) {
	dir := s.V.Unit()
	miss := func(dv float64) float64 {
		return PredictEncounter(mu, target, s.R, s.V.Add(dir.Scale(dv)), t).SignedPeriapsis() - rp
	}
	lo, hi := 0.0, math.Min(80, EscapeVelocity(mu, s.R.Norm())-s.V.Norm()-1)
	if !(hi > 0) || !(miss(lo) > 0 && miss(hi) < 0) {
		return 0, false
	}
	for i := 0; i < 40; i++ {
		mid := (lo + hi) / 2
		if miss(mid) > 0 {
			lo = mid
		} else {
			hi = mid
		}
	}
	el := StateToElements(mu, s.R, s.V.Add(dir.Scale((lo+hi)/2)))
	return el.Apoapsis(), true
}

// flybyOffset is how far inside the target's orbit to put the apoapsis so the
// vessel passes the target at periapsis radius rp rather than through its centre.
// At apoapsis the vessel moves along track, slower than the target, so the miss
// distance is the impact parameter b = rp·√(1 + 2μ/(rp·v∞²)) of the flyby
// hyperbola. Passing on the inside gives a prograde orbit around the target.
func flybyOffset(mu, r1, r2 float64, target *Body, rp float64) float64 {
	vApo := math.Sqrt(mu * (2/r2 - 2/(r1+r2)))
	vInf := math.Abs(math.Sqrt((mu+target.Mu)/target.OrbitRadius) - vApo)
	if vInf == 0 {
		return 0
	}
	return rp * math.Sqrt(1+2*target.Mu/(rp*vInf*vInf))
}

// Coast flies an unpowered vessel for duration seconds from time t under patched
// conics, handing it between primaries at each sphere of influence boundary.
// onStep, if set, sees every step after any hand-over.
func Coast(primary *Body, s State, t, duration float64, onStep func(b *Body, s State, t float64)) (*Body, State) {
	var probe = Craft{DryMass: s.M}
	end := t + duration
	for t < end {
		var dt float64
		s, dt, _ = probe.Step(primary, s, Control{}, end-t)
		if dt == 0 {
			break
		}
		t += dt
		primary, s = Transition(primary, s, t)
		if onStep != nil {
			onStep(primary, s, t)
		}
	}
	return primary, s
}
