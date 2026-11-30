package sim

import (
	"fmt"
	"math"
)

// Calc evaluates one of the course's closed form equations on the given system,
// so the calculators in the client use the same constants and formulas as the
// validation suite. Inputs and outputs are SI.
func Calc(sys *System, kind string, in map[string]float64) (map[string]float64, error) {
	get := func(name string, lo, hi float64) (float64, error) {
		v, ok := in[name]
		if !ok || !finite(v) || v < lo || v > hi {
			return 0, fmt.Errorf("%s must be between %g and %g", name, lo, hi)
		}
		return v, nil
	}
	body := func() (*Body, error) {
		id, err := get("body", 0, float64(len(sys.Bodies)-1))
		if err != nil || id != math.Trunc(id) {
			return nil, fmt.Errorf("unknown body")
		}
		return sys.Body(int(id)), nil
	}
	var errs error
	need := func(name string, lo, hi float64) float64 {
		v, err := get(name, lo, hi)
		if err != nil && errs == nil {
			errs = err
		}
		return v
	}

	switch kind {
	case "rocket":
		isp := need("isp", 1, 1000)
		m0 := need("m0", 1, 1e8)
		mf := need("mf", 1, 1e8)
		if errs != nil {
			return nil, errs
		}
		if mf >= m0 {
			return nil, fmt.Errorf("final mass must be less than starting mass")
		}
		ve := isp * G0
		return map[string]float64{"ve": ve, "ratio": m0 / mf, "dv": ve * math.Log(m0/mf)}, nil

	case "circular":
		b, err := body()
		if err != nil {
			return nil, err
		}
		alt := need("alt", 0, 1e10)
		if errs != nil {
			return nil, errs
		}
		r := b.Radius + alt
		return map[string]float64{
			"r":       r,
			"vCirc":   CircularVelocity(b.Mu, r),
			"vEsc":    EscapeVelocity(b.Mu, r),
			"period":  2 * math.Pi * math.Sqrt(r*r*r/b.Mu),
			"gravity": b.Mu / (r * r),
		}, nil

	case "ellipse":
		b, err := body()
		if err != nil {
			return nil, err
		}
		pe := need("pe", 0, 1e10)
		ap := need("ap", 0, 1e10)
		if errs != nil {
			return nil, errs
		}
		if ap < pe {
			return nil, fmt.Errorf("apoapsis must be at or above periapsis")
		}
		rp, ra := b.Radius+pe, b.Radius+ap
		a := (rp + ra) / 2
		return map[string]float64{
			"a":      a,
			"e":      (ra - rp) / (ra + rp),
			"period": 2 * math.Pi * math.Sqrt(a*a*a/b.Mu),
			"vPe":    math.Sqrt(b.Mu * (2/rp - 1/a)),
			"vAp":    math.Sqrt(b.Mu * (2/ra - 1/a)),
		}, nil

	case "hohmann":
		b, err := body()
		if err != nil {
			return nil, err
		}
		r1 := need("r1", 1, 1e13)
		r2 := need("r2", 1, 1e13)
		if errs != nil {
			return nil, errs
		}
		if r1 < b.Radius || r2 < b.Radius {
			return nil, fmt.Errorf("both orbits must be above the surface of %s", b.Name)
		}
		t := Hohmann(b.Mu, r1, r2)
		return map[string]float64{
			"dv1": t.DV1, "dv2": t.DV2, "total": math.Abs(t.DV1) + math.Abs(t.DV2),
			"time": t.Time, "phase": t.PhaseAngle,
		}, nil

	case "drag":
		b, err := body()
		if err != nil {
			return nil, err
		}
		alt := need("alt", 0, 1e6)
		v := need("v", 0, 2e4)
		cd := need("cd", 0, 10)
		area := need("area", 0, 1000)
		if errs != nil {
			return nil, errs
		}
		rho := b.Atmosphere.Density(alt)
		q := 0.5 * rho * v * v
		return map[string]float64{"rho": rho, "q": q, "drag": q * cd * area}, nil
	}
	return nil, fmt.Errorf("unknown calculator")
}
