package sim

import "testing"

// TestValidation is the spec 4.6 suite. Each Check becomes a subtest.
func TestValidation(t *testing.T) {
	for _, c := range Validate() {
		t.Run(c.Group+"/"+c.Name, func(t *testing.T) {
			if !c.Pass() {
				if c.Limit {
					t.Errorf("got %g %s, limit %g", c.Got, c.Unit, c.Expected)
				} else {
					t.Errorf("got %g %s, expected %g (rel err %.3g, tol %.3g)", c.Got, c.Unit, c.Expected, c.RelErr(), c.Tol)
				}
			}
		})
	}
}
