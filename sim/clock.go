package sim

import "fmt"

const MaxWarp = 100000

// Clock is the sim time of one flight session. Warp belongs to the session, not to
// a player, so everyone sharing a Clock shares the same now. Not safe for
// concurrent use; the owning session serialises access.
type Clock struct {
	t    float64
	warp float64
}

func NewClock(start float64) *Clock { return &Clock{t: start, warp: 1} }

func (c *Clock) Now() float64  { return c.t }
func (c *Clock) Warp() float64 { return c.warp }

func (c *Clock) SetWarp(w float64) error {
	if !finite(w) || w < 1 || w > MaxWarp {
		return fmt.Errorf("sim: warp must be between 1 and %d", MaxWarp)
	}
	c.warp = w
	return nil
}

// Tick advances sim time by real seconds times warp and returns the sim seconds elapsed.
func (c *Clock) Tick(real float64) float64 {
	if !finite(real) || real <= 0 {
		return 0
	}
	d := real * c.warp
	c.t += d
	return d
}
