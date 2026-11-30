package sim

import (
	"fmt"
	"math"
)

// Transfer autopilot (mode TransferAuto). Like the ascent autopilot it only picks
// attitude and throttle: it waits in the parking orbit for the window from
// PlanTransfer, burns prograde until the apoapsis reaches the aim point, coasts
// through the sphere of influence hand-over and burns retrograde at periapsis to
// close the orbit around the target.

type transferPhase int

const (
	transferIdle transferPhase = iota
	transferWait
	transferBurn
	transferCoast
	transferCapture
	transferDone
)

const (
	burnLeadReal = 5.0   // s of wall time the autopilot keeps before a planned burn
	replanEvery  = 30.0  // s of sim time a transfer plan stays fresh
	minTrim      = 0.001 // lowest throttle while trimming the end of a burn
	trimTime     = 0.5   // s at full thrust under which the throttle tapers
	captureDone  = 0.05  // m/s above local circular speed at which capture ends
	retargetAt   = 0.8   // fraction of the aim apoapsis after which the burn re-aims from its real state
	retargetDt   = 1.0   // s of sim time between re-aims
)

type transferState struct {
	phase     transferPhase
	to        *Body
	aim       float64 // apoapsis the departure burn cuts off at
	arriveAt  float64 // predicted closest approach, sim time
	burnStart float64 // next planned ignition, +Inf when none
	dvBefore  float64
	warned    bool
	aimedAt   float64 // sim time of the last end-of-burn re-aim

	plan                 Plan
	planOK               bool
	planAt               float64
	planBody, planTarget *Body
}

// TransferPhase is the autopilot's progress, for the HUD: 0 off, 1 waiting for
// the window, 2 departure burn, 3 coasting, 4 capture, 5 done.
func (f *Flight) TransferPhase() int { return int(f.transfer.phase) }

// SetTarget sets the transfer destination. A transfer already under way keeps
// flying to the body it left for.
func (f *Flight) SetTarget(b *Body) {
	if b != nil && !IsDestination(b.ID) {
		return
	}
	f.Target = b
}

// SetTargetID sets the destination by body id; 0 clears it. It reports whether
// the id was accepted.
func (f *Flight) SetTargetID(id int) bool {
	if id == 0 {
		f.Target = nil
		return true
	}
	if !IsDestination(id) {
		return false
	}
	root := f.Home
	for root.Parent != nil {
		root = root.Parent
	}
	if b := findBody(root, id); b != nil {
		f.Target = b
		return true
	}
	return false
}

func findBody(b *Body, id int) *Body {
	if b.ID == id {
		return b
	}
	for _, c := range b.Children {
		if f := findBody(c, id); f != nil {
			return f
		}
	}
	return nil
}

// TransferPlan is the next window to the target from the current orbit, cached
// for replanEvery sim seconds with the wait and phase angle kept current.
func (f *Flight) TransferPlan() (Plan, bool) { return f.planAt(f.Clock.Now()) }

func (f *Flight) planAt(now float64) (Plan, bool) {
	t := &f.transfer
	if f.Phase != Flying || f.Target == nil || f.Target.Parent != f.Body {
		return Plan{}, false
	}
	age := now - t.planAt
	if t.planBody == f.Body && t.planTarget == f.Target && age >= 0 && age < replanEvery {
		if !t.planOK {
			return Plan{}, false
		}
		if p := t.plan; p.Wait-age > 0 {
			p.Wait -= age
			rt, _ := f.Target.StateAt(now)
			p.Phase = PhaseAngle(f.State.R, rt)
			return p, true
		}
	}
	p, err := PlanTransfer(f.Body, f.Target, f.State, now)
	t.plan, t.planOK, t.planAt, t.planBody, t.planTarget = p, err == nil, now, f.Body, f.Target
	return p, err == nil
}

// ArrivalIn is the time to closest approach on a transfer under way, or NaN.
func (f *Flight) ArrivalIn() float64 {
	switch f.transfer.phase {
	case transferCoast:
		return f.transfer.arriveAt - f.Clock.Now()
	case transferCapture:
		if f.Throttle == 0 {
			return StateToElements(f.Body.Mu, f.State.R, f.State.V).TimeToPeriapsis()
		}
	}
	return math.NaN()
}

func (f *Flight) startTransfer() bool {
	t := &f.transfer
	switch {
	case f.Phase != Flying:
		f.emit("transfer", "The transfer autopilot needs a vessel in orbit")
		return false
	case f.Target == nil:
		f.emit("transfer", "No destination set")
		return false
	case f.Body == f.Target:
		*t = transferState{phase: transferCapture, to: f.Target, burnStart: math.Inf(1)}
		return true
	}
	p, ok := f.TransferPlan()
	if !ok {
		f.emit("transfer", "Transfers leave from a circular orbit above the atmosphere")
		return false
	}
	if dv := f.Vessel.DeltaV(); dv < p.AimDV {
		f.emit("transfer", fmt.Sprintf("Not enough Δv: the burn needs %.0f m/s, %.0f m/s left", p.AimDV, dv))
		return false
	}
	t.phase, t.to, t.warned = transferWait, f.Target, false
	t.burnStart = f.Clock.Now() + math.Max(0, p.Wait-f.burnTime(p.AimDV)/2)
	f.emit("transfer", fmt.Sprintf("Transfer to the %s armed, %.0f m/s burn", f.Target.Name, p.AimDV))
	return true
}

func (f *Flight) endTransfer(kind, msg string) {
	f.Throttle = 0
	f.Mode = Manual
	f.PitchCmd, f.HeadingCmd = f.Pitch, f.Heading
	f.transfer.phase = transferIdle
	f.transfer.burnStart = math.Inf(1)
	f.emit(kind, msg)
}

// transferStepLimit stops a coasting step at the planned ignition, so a burn
// starts on time instead of somewhere inside a long coast step.
func (f *Flight) transferStepLimit(rem float64) float64 {
	b := f.transfer.burnStart
	if f.Mode != TransferAuto || f.Throttle > 0 || !finite(b) || b <= f.stepTime {
		return rem
	}
	return math.Min(rem, math.Max(b-f.stepTime, 1e-3))
}

// trimThrottle tapers a burn so its last metres per second come in small steps.
func (f *Flight) trimThrottle(need float64) float64 {
	accel := f.Vessel.Craft().Engine.Thrust(1) / f.State.M
	if !(accel > 0) {
		return 1
	}
	return clamp(need/(trimTime*accel), minTrim, 1)
}

func (f *Flight) transferGuidance() {
	t := &f.transfer
	now, s, b := f.stepTime, f.State, f.Body
	switch t.phase {
	case transferWait:
		f.Throttle = 0
		f.pointAt(s.V)
		if f.Target != t.to {
			f.endTransfer("transfer", "Destination changed, transfer autopilot off")
			return
		}
		p, ok := f.planAt(now)
		if !ok {
			f.endTransfer("transfer", "No transfer window from this orbit")
			return
		}
		t.burnStart = now + math.Max(0, p.Wait-f.burnTime(p.AimDV)/2)
		if now >= t.burnStart {
			p = p.Refined()
			t.plan = p
			t.phase, t.aim, t.arriveAt, t.dvBefore, t.aimedAt = transferBurn, p.Aim, p.ArriveAt, f.Vessel.DeltaV(), math.Inf(-1)
			t.burnStart = math.Inf(1)
			f.emit("tli", departureName(t.to)+" burn")
		}
	case transferBurn:
		f.pointAt(s.V)
		el := StateToElements(b.Mu, s.R, s.V)
		if el.E >= 1 || el.Apoapsis() >= t.aim {
			f.Throttle = 0
			t.phase = transferCoast
			f.emit("tlidone", fmt.Sprintf("Burn complete, %.0f m/s. Coasting to the %s", t.dvBefore-f.Vessel.DeltaV(), t.to.Name))
			return
		}
		if f.Vessel.DeltaV() == 0 {
			f.endTransfer("transfer", "Out of propellant before the burn finished")
			return
		}
		if el.Apoapsis() > retargetAt*t.aim && now-t.aimedAt >= retargetDt {
			t.aimedAt = now
			if aim, ok := Retarget(b.Mu, t.to, s, now, t.to.Radius+TransferPeriAlt); ok {
				t.aim = aim
				if enc := PredictEncounter(b.Mu, t.to, s.R, s.V, now); enc.Entered {
					t.arriveAt = enc.T + enc.Rel.TimeToPeriapsis()
				}
			}
		}
		r := s.R.Norm()
		f.Throttle = f.trimThrottle(math.Sqrt(b.Mu*(2/r-2/(r+t.aim))) - s.V.Norm())
	case transferCoast:
		f.Throttle = 0
		f.pointAt(s.V)
		if b == t.to {
			t.phase = transferCapture
		}
	case transferCapture:
		if b != t.to {
			f.endTransfer("transfer", "Left the "+t.to.Name+"'s sphere of influence before capture")
			return
		}
		f.pointAt(s.V.Scale(-1))
		el := StateToElements(b.Mu, s.R, s.V)
		if el.Periapsis() < b.Radius && !t.warned {
			t.warned = true
			f.emit("warning", "Periapsis is below the surface")
		}
		if f.Throttle == 0 {
			rp := el.Periapsis()
			dv := math.Sqrt(b.Mu*(2/rp-1/el.A)) - CircularVelocity(b.Mu, rp)
			ttp := el.TimeToPeriapsis()
			t.burnStart = now + ttp - f.burnTime(dv)/2
			if !finite(ttp) {
				t.burnStart = now // already outbound past periapsis: brake now
			}
			if now < t.burnStart {
				return
			}
			t.burnStart = math.Inf(1)
			f.emit("capture", "Capture burn")
		}
		need := s.V.Norm() - CircularVelocity(b.Mu, s.R.Norm())
		if need <= captureDone || f.Vessel.DeltaV() == 0 {
			el = StateToElements(b.Mu, s.R, s.V)
			f.endTransfer("orbit", fmt.Sprintf("%s orbit, %.0f × %.0f km", b.Name,
				(el.Periapsis()-b.Radius)/1000, (el.Apoapsis()-b.Radius)/1000))
			t.phase = transferDone
			// Arrived: back to real time, or the clock jumps straight back to the
			// warp asked for on the way out and the new orbit whips past.
			f.warpLevel = 0
			return
		}
		f.Throttle = f.trimThrottle(need)
	}
}

func departureName(to *Body) string {
	if to.ID == MoonID {
		return "Trans-lunar injection"
	}
	return "Transfer"
}

// changePrimary is the patched conic hand-over (spec 4.4): the state has already
// been re-expressed relative to the new primary.
func (f *Flight) changePrimary(b *Body, s State) {
	from := f.Body
	f.Body, f.State = b, s
	if b.Parent == from {
		f.emit("soi", "Entered the "+b.Name+"'s sphere of influence")
	} else {
		f.emit("soi", "Left the "+from.Name+"'s sphere of influence")
	}
}
