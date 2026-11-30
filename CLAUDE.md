The project spec lives in docs/SPEC.md. Read it before writing code.

@docs/SPEC.md

Phases 0, 1 and 2 are done, phase 3 (multiplayer) works with simplified
netcode, and shared cockpits plus room voice chat (part of phase 4) work;
see README. The UI uses HeroUI v3 components on Tailwind v4.

- Physics lives only in `/sim` (Go). The browser runs it as WebAssembly via
  `sim/cmd/wasm`; never reimplement physics in TypeScript.
- The telemetry layout lives in `sim/pack.go` and is mirrored in
  `web/src/sim/layout.ts`. Change both and bump `LayoutVersion` together.
- The wire protocol lives in `server/protocol.go` and is mirrored in
  `web/src/net/protocol.ts`.
- Before calling anything done: `go test ./...` and `go run ./cmd/validate` in
  `/sim`, `go test ./...` in `/server`, and `npm run build` in `/web`.
