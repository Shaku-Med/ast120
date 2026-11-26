The project spec lives in docs/SPEC.md. Read it before writing code.

@docs/SPEC.md

Phases 0 and 1 are done, phase 3 (multiplayer) works with simplified
netcode, and shared cockpits (part of phase 4) work; see README. Phase 2
(adjustable world parameters) is still to do.

- Physics lives only in `/sim` (Go). The browser runs it as WebAssembly via
  `sim/cmd/wasm`; never reimplement physics in TypeScript.
- The telemetry layout lives in `sim/pack.go` and is mirrored in
  `web/src/sim/layout.ts`. Change both and bump `LayoutVersion` together.
- The wire protocol lives in `server/protocol.go` and is mirrored in
  `web/src/net/protocol.ts`.
- Before calling anything done: `go test ./...` and `go run ./cmd/validate` in
  `/sim`, `go test ./...` in `/server`, and `npm run build` in `/web`.
