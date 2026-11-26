//go:build js && wasm

// Command wasm exposes the sim to the browser as globalThis.orbitalSim, so the
// client runs exactly the validated physics instead of a TypeScript copy.
package main

import (
	"encoding/binary"
	"encoding/json"
	"math"
	"syscall/js"

	"ast120/sim"
)

var (
	sys     = sim.NewSolarSystem()
	presets = sim.Presets()
	flight  = sim.NewFlight(sys.Earth, presets[0])

	floats  [sim.TelemetryLen]float64
	orbit   []float64
	scratch []byte
)

func main() {
	api := js.Global().Get("Object").New()
	def := func(name string, fn func(args []js.Value) any) {
		api.Set(name, js.FuncOf(func(_ js.Value, args []js.Value) any { return fn(args) }))
	}

	def("presets", func([]js.Value) any { return mustJSON(presets) })
	def("reset", func(a []js.Value) any {
		i := int(num(a, 0))
		if i >= 0 && i < len(presets) {
			target := flight.Target
			flight = sim.NewFlight(sys.Earth, presets[i])
			flight.SetTarget(target)
		}
		return nil
	})
	def("launch", func([]js.Value) any { flight.Launch(); return nil })
	def("stage", func([]js.Value) any { flight.Stage(); return nil })
	def("mode", func(a []js.Value) any { flight.SetMode(int(num(a, 0))); return nil })
	def("throttle", func(a []js.Value) any { flight.SetThrottle(num(a, 0)); return nil })
	def("warp", func(a []js.Value) any {
		if l := num(a, 0); !math.IsNaN(l) {
			flight.SetWarpLevel(int(l))
		}
		return flight.WarpLevel()
	})
	def("target", func(a []js.Value) any {
		id := num(a, 0)
		if math.IsNaN(id) || id != math.Trunc(id) {
			return false
		}
		return flight.SetTargetID(int(id))
	})
	def("step", func(a []js.Value) any {
		dt := num(a, 0)
		flight.Input(num(a, 1), num(a, 2), num(a, 3), dt)
		flight.Update(dt)
		return nil
	})
	def("telemetry", func(a []js.Value) any { return copyOut(a, sim.PackTelemetry(flight.Telemetry(), floats[:])) })
	def("orbit", func(a []js.Value) any {
		orbit = flight.PackOrbit(orbit)
		copyOut(a, orbit)
		return len(orbit) / 3
	})
	def("events", func([]js.Value) any { return mustJSON(flight.DrainEvents()) })
	def("validate", func([]js.Value) any { return mustJSON(checksJSON()) })

	js.Global().Set("orbitalSim", api)
	select {}
}

func num(args []js.Value, i int) float64 {
	if i >= len(args) || args[i].Type() != js.TypeNumber {
		return math.NaN()
	}
	return args[i].Float()
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return "null"
	}
	return string(b)
}

// copyOut writes little-endian float64s into the caller's Uint8Array and
// returns how many floats fit.
func copyOut(args []js.Value, vals []float64) int {
	if len(args) == 0 || !args[0].InstanceOf(js.Global().Get("Uint8Array")) {
		return 0
	}
	dst := args[0]
	n := min(len(vals), dst.Length()/8)
	if cap(scratch) < 8*n {
		scratch = make([]byte, 8*n)
	}
	buf := scratch[:8*n]
	for i := 0; i < n; i++ {
		binary.LittleEndian.PutUint64(buf[8*i:], math.Float64bits(vals[i]))
	}
	js.CopyBytesToJS(dst, buf)
	return n
}

type checkRow struct {
	Group    string  `json:"group"`
	Name     string  `json:"name"`
	Unit     string  `json:"unit"`
	Expected float64 `json:"expected"`
	Got      float64 `json:"got"`
	Tol      float64 `json:"tol"`
	Limit    bool    `json:"limit"`
	RelErr   float64 `json:"relErr"`
	Pass     bool    `json:"pass"`
}

func checksJSON() []checkRow {
	var rows []checkRow
	for _, c := range sim.Validate() {
		r := checkRow{c.Group, c.Name, c.Unit, c.Expected, c.Got, c.Tol, c.Limit, c.RelErr(), c.Pass()}
		if math.IsNaN(r.Got) || math.IsInf(r.Got, 0) || math.IsNaN(r.RelErr) || math.IsInf(r.RelErr, 0) {
			r.Got, r.RelErr, r.Pass = 0, 1, false // JSON cannot carry NaN or Inf
		}
		rows = append(rows, r)
	}
	return rows
}
