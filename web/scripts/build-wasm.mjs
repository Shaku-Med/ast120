// Builds /sim to WebAssembly and copies Go's JS runtime shim next to it.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const simDir = join(here, '..', '..', 'sim')
const outDir = join(here, '..', 'public')
mkdirSync(outDir, { recursive: true })

execFileSync('go', ['build', '-trimpath', '-ldflags=-s -w', '-o', join(outDir, 'sim.wasm'), './cmd/wasm'], {
  cwd: simDir,
  env: { ...process.env, GOOS: 'js', GOARCH: 'wasm' },
  stdio: 'inherit',
})

const goroot = execFileSync('go', ['env', 'GOROOT'], { encoding: 'utf8' }).trim()
const shim = [join(goroot, 'lib', 'wasm', 'wasm_exec.js'), join(goroot, 'misc', 'wasm', 'wasm_exec.js')].find(existsSync)
if (!shim) throw new Error('wasm_exec.js not found under GOROOT')
copyFileSync(shim, join(outDir, 'wasm_exec.js'))
console.log('built public/sim.wasm')
