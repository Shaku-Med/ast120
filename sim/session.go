package sim

import "math"

// Session is a set of flights sharing one clock (spec 5.1). Warp belongs to the
// session: it runs at the lowest level any member asked for, drops to the
// physics limit while any member is burning or in the atmosphere, and ramps down
// ahead of any member's planned autopilot burn.
type Session struct {
	Clock   *Clock
	Body    *Body
	Flights []*Flight
	level   int
}

func NewSession(body *Body) *Session {
	return &Session{Clock: NewClock(0), Body: body}
}

// Join adds a flight from the given pad on the session clock.
func (s *Session) Join(p Preset, padLongitude float64) *Flight {
	f := NewFlightOn(s.Clock, s.Body, p, padLongitude)
	f.warpLevel = s.level
	s.Flights = append(s.Flights, f)
	return f
}

// Replace swaps a member's flight for a fresh one on the same pad, keeping the clock.
func (s *Session) Replace(old *Flight, p Preset) *Flight {
	f := NewFlightOn(s.Clock, s.Body, p, old.PadLongitude)
	f.warpLevel = 0
	for i, g := range s.Flights {
		if g == old {
			s.Flights[i] = f
		}
	}
	return f
}

func (s *Session) Leave(f *Flight) {
	kept := s.Flights[:0]
	for _, g := range s.Flights {
		if g != f {
			kept = append(kept, g)
		}
	}
	clear(s.Flights[len(kept):])
	s.Flights = kept
}

// WarpLevel is the level the session is running at.
func (s *Session) WarpLevel() int { return s.level }

// Vote works out the session warp from every member's request.
func (s *Session) Vote() int {
	if len(s.Flights) == 0 {
		return 0
	}
	level := len(WarpLevels) - 1
	for _, f := range s.Flights {
		level = min(level, f.warpLevel)
		for level > 0 && WarpLevels[level] > f.warpLimit() {
			level--
		}
	}
	return level
}

// Update ticks the shared clock once and advances every flight by the same dt.
func (s *Session) Update(realDt float64) {
	if !finite(realDt) || realDt <= 0 {
		return
	}
	s.level = s.Vote()
	_ = s.Clock.SetWarp(WarpLevels[s.level])
	dt := s.Clock.Tick(math.Min(realDt, maxRealStep))
	for _, f := range s.Flights {
		f.Advance(dt)
	}
}
