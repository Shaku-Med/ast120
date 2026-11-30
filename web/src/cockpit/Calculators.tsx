import { Alert, Button, Modal, Tabs } from '@heroui/react'
import { useState, type ReactNode } from 'react'
import * as fmt from '../format'
import type { SimClient } from '../sim/client'
import { Field, Picker, Row } from './ui'

const BODIES = [
  { id: '1', label: 'Earth (your world)' },
  { id: '2', label: 'Moon' },
  { id: '3', label: 'Mars' },
]
const CENTRES = [{ id: '0', label: 'Sun' }, ...BODIES]

const km = (m: number) => fmt.distance(m)
const days = (s: number) => `${fmt.fixed(s / 86400, 1)} days`

// One calculator: inputs on the left, the equation and its answer on the right.
function Calc({ client, kind, inputs, formula, show, children }: {
  client: SimClient
  kind: string
  inputs: Record<string, number>
  formula: string
  show: (v: Record<string, number>) => ReactNode
  children: ReactNode
}) {
  const r = client.calc(kind, inputs)
  return (
    <div className="grid gap-5 pt-4 sm:grid-cols-2">
      <div className="flex flex-col gap-3">{children}</div>
      <div className="flex flex-col gap-2">
        <span className="caps">Equation</span>
        <code className="value whitespace-pre-line rounded-md bg-default px-3 py-2 text-xs leading-relaxed">{formula}</code>
        <span className="caps mt-2">Result</span>
        {r.ok ? <div>{show(r.values)}</div> : <Alert status="danger"><Alert.Content><Alert.Description>{r.error}</Alert.Description></Alert.Content></Alert>}
      </div>
    </div>
  )
}

function Rocket({ client }: { client: SimClient }) {
  const [isp, setIsp] = useState(300)
  const [m0, setM0] = useState(50000)
  const [mf, setMf] = useState(12000)
  return (
    <Calc client={client} kind="rocket" inputs={{ isp, m0, mf }}
      formula="Δv = Isp · g₀ · ln(m₀ / m_f)"
      show={(v) => (
        <>
          <Row label="Exhaust velocity" value={fmt.speed(v.ve)} />
          <Row label="Mass ratio" value={fmt.fixed(v.ratio, 3)} />
          <Row label="Δv" value={fmt.speed(v.dv)} />
        </>
      )}
    >
      <Field label="Specific impulse" unit="s" value={isp} onChange={setIsp} min={1} max={1000} step={5} />
      <Field label="Starting mass" unit="kg" value={m0} onChange={setM0} min={0} max={1e8} step={1000} digits={0} />
      <Field label="Final mass" unit="kg" value={mf} onChange={setMf} min={0} max={1e8} step={1000} digits={0} />
    </Calc>
  )
}

function Circular({ client }: { client: SimClient }) {
  const [body, setBody] = useState('1')
  const [alt, setAlt] = useState(200)
  return (
    <Calc client={client} kind="circular" inputs={{ body: Number(body), alt: alt * 1000 }}
      formula={'v = √(μ / r)    v_esc = √(2μ / r)\nP = 2π √(r³ / μ)'}
      show={(v) => (
        <>
          <Row label="Orbit radius" value={km(v.r)} />
          <Row label="Circular speed" value={fmt.speed(v.vCirc)} />
          <Row label="Escape speed" value={fmt.speed(v.vEsc)} />
          <Row label="Period" value={fmt.duration(v.period)} />
          <Row label="Gravity there" value={`${fmt.fixed(v.gravity, 3)} m/s²`} />
        </>
      )}
    >
      <Picker label="Body" value={body} options={BODIES} onChange={setBody} />
      <Field label="Altitude" unit="km" value={alt} onChange={setAlt} min={0} max={1e7} step={50} digits={1} />
    </Calc>
  )
}

function Ellipse({ client }: { client: SimClient }) {
  const [body, setBody] = useState('1')
  const [pe, setPe] = useState(200)
  const [ap, setAp] = useState(35786)
  return (
    <Calc client={client} kind="ellipse" inputs={{ body: Number(body), pe: pe * 1000, ap: ap * 1000 }}
      formula={'a = (r_p + r_a) / 2    e = (r_a − r_p) / (r_a + r_p)\nP² = 4π² a³ / μ    v² = μ (2/r − 1/a)'}
      show={(v) => (
        <>
          <Row label="Semi-major axis" value={km(v.a)} />
          <Row label="Eccentricity" value={fmt.fixed(v.e, 4)} />
          <Row label="Period" value={fmt.duration(v.period)} />
          <Row label="Speed at periapsis" value={fmt.speed(v.vPe)} />
          <Row label="Speed at apoapsis" value={fmt.speed(v.vAp)} />
        </>
      )}
    >
      <Picker label="Body" value={body} options={BODIES} onChange={setBody} />
      <Field label="Periapsis altitude" unit="km" value={pe} onChange={setPe} min={0} max={1e7} step={50} digits={1} />
      <Field label="Apoapsis altitude" unit="km" value={ap} onChange={setAp} min={0} max={1e7} step={50} digits={1} />
    </Calc>
  )
}

const HOHMANN_PRESETS = [
  { label: 'Earth to Mars', body: '0', r1: 1.496e8, r2: 2.279e8 },
  { label: 'LEO to GEO', body: '1', r1: 6571, r2: 42164 },
  { label: 'LEO to the Moon', body: '1', r1: 6571, r2: 384400 },
]

function Hohmann({ client }: { client: SimClient }) {
  const [body, setBody] = useState('0')
  const [r1, setR1] = useState(1.496e8)
  const [r2, setR2] = useState(2.279e8)
  return (
    <Calc client={client} kind="hohmann" inputs={{ body: Number(body), r1: r1 * 1000, r2: r2 * 1000 }}
      formula={'Δv₁ = √(μ/r₁) (√(2r₂/(r₁+r₂)) − 1)\nΔv₂ = √(μ/r₂) (1 − √(2r₁/(r₁+r₂)))\nt = π √((r₁+r₂)³ / 8μ)\nφ = π − ω₂ t'}
      show={(v) => (
        <>
          <Row label="Departure burn Δv₁" value={fmt.speed(v.dv1)} />
          <Row label="Arrival burn Δv₂" value={fmt.speed(v.dv2)} />
          <Row label="Total" value={fmt.speed(v.total)} />
          <Row label="Transfer time" value={v.time > 3 * 86400 ? days(v.time) : fmt.duration(v.time)} />
          <Row label="Phase angle at departure" value={fmt.degrees(v.phase)} />
        </>
      )}
    >
      <div className="flex flex-wrap gap-1.5">
        {HOHMANN_PRESETS.map((p) => (
          <Button key={p.label} size="sm" variant="tertiary" onPress={() => { setBody(p.body); setR1(p.r1); setR2(p.r2) }}>
            {p.label}
          </Button>
        ))}
      </div>
      <Picker label="Central body" value={body} options={CENTRES} onChange={setBody} />
      <Field label="Starting orbit radius" unit="km" value={r1} onChange={setR1} min={0} max={1e10} step={100} digits={0} />
      <Field label="Target orbit radius" unit="km" value={r2} onChange={setR2} min={0} max={1e10} step={100} digits={0} />
    </Calc>
  )
}

function Drag({ client }: { client: SimClient }) {
  const [body, setBody] = useState('1')
  const [alt, setAlt] = useState(11)
  const [v, setV] = useState(400)
  const [cd, setCd] = useState(0.3)
  const [area, setArea] = useState(4.5)
  return (
    <Calc client={client} kind="drag" inputs={{ body: Number(body), alt: alt * 1000, v, cd, area }}
      formula={'ρ(h) = ρ₀ · e^(−h / H)\nq = ½ ρ v²    F_d = q · C_d · A'}
      show={(r) => (
        <>
          <Row label="Air density" value={`${r.rho < 0.001 && r.rho > 0 ? r.rho.toExponential(3) : fmt.fixed(r.rho, 4)} kg/m³`} />
          <Row label="Dynamic pressure" value={fmt.pressure(r.q)} />
          <Row label="Drag force" value={r.drag < 10000 ? `${fmt.fixed(r.drag, 0)} N` : `${fmt.fixed(r.drag / 1000, 1)} kN`} />
        </>
      )}
    >
      <Picker label="Body" value={body} options={BODIES.filter((b) => b.id !== '2')} onChange={setBody} />
      <Field label="Altitude" unit="km" value={alt} onChange={setAlt} min={0} max={1000} step={1} digits={1} />
      <Field label="Speed" unit="m/s" value={v} onChange={setV} min={0} max={20000} step={50} digits={0} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Drag coefficient" value={cd} onChange={setCd} min={0} max={10} step={0.05} />
        <Field label="Area" unit="m²" value={area} onChange={setArea} min={0} max={1000} step={0.5} />
      </div>
    </Calc>
  )
}

// Calculators are the course equations with your own numbers. Each one calls the
// Go physics core, so the answers use the same constants the simulation flies on.
export function Calculators({ client, isOpen, onOpenChange }: {
  client: SimClient
  isOpen: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Modal>
      <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange} variant="blur">
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog aria-label="Calculators" className="w-full sm:max-w-[760px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Calculators</Modal.Heading>
              <p className="text-sm text-muted">Type your own numbers. The answers come from the same Go code the simulator flies on.</p>
            </Modal.Header>
            <Modal.Body>
              <Tabs>
                <Tabs.ListContainer>
                  <Tabs.List aria-label="Calculator">
                    <Tabs.Tab id="rocket">Rocket equation<Tabs.Indicator /></Tabs.Tab>
                    <Tabs.Tab id="circular">Orbit speed<Tabs.Indicator /></Tabs.Tab>
                    <Tabs.Tab id="ellipse">Ellipse<Tabs.Indicator /></Tabs.Tab>
                    <Tabs.Tab id="hohmann">Hohmann<Tabs.Indicator /></Tabs.Tab>
                    <Tabs.Tab id="drag">Drag<Tabs.Indicator /></Tabs.Tab>
                  </Tabs.List>
                </Tabs.ListContainer>
                <Tabs.Panel id="rocket"><Rocket client={client} /></Tabs.Panel>
                <Tabs.Panel id="circular"><Circular client={client} /></Tabs.Panel>
                <Tabs.Panel id="ellipse"><Ellipse client={client} /></Tabs.Panel>
                <Tabs.Panel id="hohmann"><Hohmann client={client} /></Tabs.Panel>
                <Tabs.Panel id="drag"><Drag client={client} /></Tabs.Panel>
              </Tabs>
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  )
}
