import type { Axes } from './sim/client'

const held = new Set<string>()

const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(t.tagName))

export function axes(): Axes {
  const a = (pos: string, neg: string) => (held.has(pos) ? 1 : 0) - (held.has(neg) ? 1 : 0)
  return { pitch: a('KeyW', 'KeyS'), yaw: a('KeyD', 'KeyA'), throttle: a('KeyR', 'KeyF') }
}

const AXIS_KEYS = new Set(['KeyW', 'KeyS', 'KeyA', 'KeyD', 'KeyR', 'KeyF'])

// Some virtual keyboards and remote desktops send punctuation with an empty code.
const BY_KEY: Record<string, string> = { ',': 'Comma', '.': 'Period', '<': 'Comma', '>': 'Period' }
const codeOf = (e: KeyboardEvent) => e.code || BY_KEY[e.key] || ''

// bindKeys wires held axes and one-shot actions. Handled keys never reach the
// page, so a focused button cannot also fire on Space.
export function bindKeys(actions: Record<string, () => void>) {
  const down = (e: KeyboardEvent) => {
    if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return
    const code = codeOf(e)
    if (AXIS_KEYS.has(code)) {
      held.add(code)
      e.preventDefault()
      return
    }
    const fn = actions[code]
    if (fn) {
      e.preventDefault()
      if (!e.repeat) fn()
    }
  }
  const up = (e: KeyboardEvent) => {
    const code = codeOf(e)
    held.delete(code)
    if (actions[code] && !isTyping(e.target)) e.preventDefault()
  }
  const clear = () => held.clear()
  window.addEventListener('keydown', down)
  window.addEventListener('keyup', up)
  window.addEventListener('blur', clear)
  return () => {
    window.removeEventListener('keydown', down)
    window.removeEventListener('keyup', up)
    window.removeEventListener('blur', clear)
  }
}
