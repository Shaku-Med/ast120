import { Alert, Button, Modal, Slider } from '@heroui/react'
import { useEffect, useState } from 'react'
import * as fmt from '../format'
import type { SimClient, World } from '../sim/client'
import { I } from '../sim/layout'
import { Field, Row } from './ui'

interface Param {
  key: keyof World
  label: string
  unit: string
  min: number
  max: number
  step: number // slider
  fine: number // typed value
  digits: number
  scale: number // shown value = world value / scale
  note: string
}

// Ranges match sim.WorldRanges; the Go side rejects anything outside them.
const PARAMS: Param[] = [
  { key: 'gravity', label: 'Surface gravity', unit: 'm/s²', min: 0.1, max: 30, step: 0.1, fine: 0.01, digits: 2, scale: 1, note: 'Sets μ = g·R² for the planet' },
  { key: 'rho0', label: 'Air density at sea level', unit: 'kg/m³', min: 0, max: 10, step: 0.025, fine: 0.001, digits: 3, scale: 1, note: '0 removes the atmosphere' },
  { key: 'scaleHeight', label: 'Scale height', unit: 'm', min: 1000, max: 30000, step: 100, fine: 1, digits: 0, scale: 1, note: 'How fast the air thins: ρ₀·e^(−h/H)' },
  { key: 'isp', label: 'Specific impulse', unit: 's', min: 100, max: 450, step: 5, fine: 1, digits: 0, scale: 1, note: 'Every engine scales by Isp / 300' },
  { key: 'cd', label: 'Drag coefficient', unit: '', min: 0.05, max: 2, step: 0.05, fine: 0.01, digits: 2, scale: 1, note: 'Applied to every stage' },
  { key: 'radius', label: 'Planet radius', unit: 'km', min: 1000, max: 20000, step: 10, fine: 1, digits: 0, scale: 1000, note: 'Keeps gravity, so mass grows with R²' },
]

const SCENARIOS: { label: string; change: (d: World) => World }[] = [
  { label: 'Real Earth', change: (d) => d },
  { label: 'No air', change: (d) => ({ ...d, rho0: 0 }) },
  { label: 'Thick air', change: (d) => ({ ...d, rho0: 5 }) },
  { label: 'Heavy world', change: (d) => ({ ...d, gravity: 15 }) },
  { label: 'Mars like', change: (d) => ({ ...d, gravity: 3.71, rho0: 0.02, scaleHeight: 11100, radius: 3.39e6 }) },
  { label: 'Better engines', change: (d) => ({ ...d, isp: 420 }) },
]

const same = (a: World, b: World) => PARAMS.every((p) => Math.abs(a[p.key] - b[p.key]) < 1e-9 * Math.max(1, Math.abs(b[p.key])))

// WorldLab is the spec section 8 experiment: change the planet and the engines,
// put the rocket back on the pad, and see what it does to the numbers.
export function WorldLab({ client, isOpen, onOpenChange, onApplied }: {
  client: SimClient
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  onApplied: (w: World) => void
}) {
  const defaults = client.worldDefaults()
  const current = client.world()
  const [draft, setDraft] = useState<World | null>(current)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (isOpen) {
      setDraft(client.world())
      setError(null)
    }
  }, [isOpen, client])

  if (!defaults || !current || !draft) return null
  const set = (k: keyof World, v: number) => setDraft({ ...draft, [k]: v })
  const dirty = !same(draft, current)

  const apply = () => {
    const err = client.setWorld(draft)
    setError(err)
    if (!err) onApplied(draft)
  }

  const t = client.t
  const report = client.report()
  const orbit = client.calc('circular', { body: 1, alt: 200e3 })
  const surface = client.calc('circular', { body: 1, alt: 0 })

  return (
    <Modal>
      <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange} variant="blur">
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog aria-label="World lab" className="w-full sm:max-w-[720px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>World lab</Modal.Heading>
              <p className="text-sm text-muted">
                Change the planet and the engines, then fly the same rocket again. Nothing here is scripted: the
                integrator flies whatever world you give it.
              </p>
            </Modal.Header>
            <Modal.Body className="flex flex-col gap-5">
              {client.online && (
                <Alert status="default">
                  <Alert.Content>
                    <Alert.Title>Solo only</Alert.Title>
                    <Alert.Description>A room flies on real Earth so everyone shares one world. Fly solo to experiment.</Alert.Description>
                  </Alert.Content>
                </Alert>
              )}
              <div className="flex flex-wrap gap-1.5">
                {SCENARIOS.map((s) => (
                  <Button key={s.label} size="sm" variant="tertiary" isDisabled={client.online} onPress={() => setDraft(s.change(defaults))}>
                    {s.label}
                  </Button>
                ))}
              </div>

              <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2">
                {PARAMS.map((p) => {
                  const shown = draft[p.key] / p.scale
                  return (
                    <div key={p.key} className="flex flex-col gap-2">
                      <Field
                        label={p.label}
                        unit={p.unit || undefined}
                        value={shown}
                        min={p.min}
                        max={p.max}
                        step={p.fine}
                        digits={p.digits}
                        isDisabled={client.online}
                        onChange={(v) => set(p.key, v * p.scale)}
                      />
                      <Slider
                        aria-label={p.label}
                        value={shown}
                        minValue={p.min}
                        maxValue={p.max}
                        step={p.step}
                        isDisabled={client.online}
                        onChange={(v) => typeof v === 'number' && set(p.key, v * p.scale)}
                      >
                        <Slider.Track>
                          <Slider.Fill />
                          <Slider.Thumb />
                        </Slider.Track>
                      </Slider>
                      <span className="text-xs text-muted">
                        {p.note}. Earth: {fmt.fixed(defaults[p.key] / p.scale, p.digits)}{p.unit && ` ${p.unit}`}
                      </span>
                    </div>
                  )
                })}
              </div>

              {error && (
                <Alert status="danger">
                  <Alert.Content><Alert.Description>{error}</Alert.Description></Alert.Content>
                </Alert>
              )}

              <section className="rounded-lg border border-border p-3">
                <div className="mb-1 flex items-baseline justify-between">
                  <span className="caps">The world you are flying now</span>
                  {dirty && <span className="text-xs text-muted">Apply to update</span>}
                </div>
                <Row label="Circular speed at 200 km" value={orbit.ok ? fmt.speed(orbit.values.vCirc) : '—'} />
                <Row label="Escape speed from the surface" value={surface.ok ? fmt.speed(surface.values.vEsc) : '—'} />
                <Row label={`Δv in the tanks (${client.presets[client.preset]?.name ?? ''})`} value={report ? fmt.speed(report.deltaVBudget) : '—'} />
                <Row label="Thrust to weight at liftoff" value={fmt.fixed(t[I.twr])} />
                {t[I.twr] > 0 && t[I.twr] < 1 && <p className="mt-2 text-xs text-danger">Thrust is less than weight. This rocket will not leave the pad.</p>}
              </section>
            </Modal.Body>
            <Modal.Footer>
              <Button variant="ghost" isDisabled={client.online} onPress={() => setDraft(defaults)}>Reset to Earth</Button>
              <Button variant="primary" isDisabled={client.online || !dirty} onPress={apply}>Apply and go to the pad</Button>
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  )
}
