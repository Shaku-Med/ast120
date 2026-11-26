package sim

// Telemetry wire layout: little-endian float64s, shared by the browser build
// (cmd/wasm) and the multiplayer server. Mirrored in web/src/sim/layout.ts.
// Bump LayoutVersion on any change.
const (
	LayoutVersion = 5
	BaseFields    = 65 // 49 debris count, 50 pad longitude, 51 to 64 primary and transfer
	DebrisFields  = 7
	TelemetryLen  = BaseFields + MaxDebris*DebrisFields
	OrbitPoints   = 256
)

func b2f(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

// PackTelemetry writes t into out, which must hold TelemetryLen values.
func PackTelemetry(t Telemetry, out []float64) []float64 {
	f := out[:TelemetryLen]
	clear(f)
	el := t.Elements
	copy(f, []float64{
		LayoutVersion, t.Time, t.MET, t.Countdown, t.Warp, float64(t.WarpLevel),
		float64(t.Phase), float64(t.Mode), b2f(t.AscentDone),
		t.R.X, t.R.Y, t.R.Z, t.V.X, t.V.Y, t.V.Z, t.Dir.X, t.Dir.Y, t.Dir.Z,
		t.Mass, t.Throttle, t.Pitch, t.Heading,
		float64(t.Stage), float64(t.Stages), t.StageFuel, t.StackLength,
		t.Altitude, t.SurfaceSpeed, t.OrbitalSpeed, t.VerticalSpeed,
		t.Apoapsis, t.Periapsis, el.A, el.E, el.I, t.Period, t.TimeToApo,
		t.DynamicPressure, t.TWR, t.DeltaV, t.DeltaVSpent,
		t.BodyRotation, t.BodyRadius,
		t.SunDir.X, t.SunDir.Y, t.SunDir.Z, t.MoonPos.X, t.MoonPos.Y, t.MoonPos.Z,
	})
	n := min(len(t.Debris), MaxDebris)
	f[49] = float64(n)
	f[50] = t.PadLongitude
	copy(f[51:], []float64{
		float64(t.Primary), t.PrimaryPos.X, t.PrimaryPos.Y, t.PrimaryPos.Z, t.PrimaryRadius,
		float64(t.Target), t.Window, t.TransferDV, t.TransferTime, t.PhaseAngle, t.PhaseWant,
		float64(t.TransferPhase), t.ArrivalIn, t.BurnTime,
	})
	for i := 0; i < n; i++ {
		d := t.Debris[i]
		o := BaseFields + i*DebrisFields
		copy(f[o:], []float64{d.State.R.X, d.State.R.Y, d.State.R.Z, float64(d.Stage), d.Axis.X, d.Axis.Y, d.Axis.Z})
	}
	return f
}

// PackOrbit flattens the predicted path into x, y, z triples.
func (f *Flight) PackOrbit(out []float64) []float64 {
	out = out[:0]
	for _, p := range f.OrbitPath(OrbitPoints) {
		out = append(out, p.X, p.Y, p.Z)
	}
	return out
}
