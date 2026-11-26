import * as fmt from '../format'
import { canVoteFor, DESTINATIONS, destinationName, NO_DESTINATION } from '../net/protocol'
import type { SimClient } from '../sim/client'
import { I, Phase, TransferPhase } from '../sim/layout'

const STAGE = ['', 'Waiting for the window', 'Departure burn', 'Coasting', 'Capture', 'In orbit']

// burnIn is the time until the departure burn starts: the burn is centred on the
// window, so it lights half its length early.
export function burnIn(t: Float64Array) {
  const w = t[I.window]
  const b = t[I.burnTime]
  return Number.isFinite(w) ? Math.max(0, w - (Number.isFinite(b) ? b / 2 : 0)) : NaN
}

// transferStatus is the one line the clock strip shows about the transfer.
export function transferStatus(t: Float64Array): string | null {
  if (t[I.phase] !== Phase.Flying || !t[I.target]) return null
  const name = destinationName(t[I.target])
  const stage = t[I.transferPhase]
  if (stage === TransferPhase.Burning) return 'Departure burn'
  if (stage === TransferPhase.Coasting || stage === TransferPhase.Capture) {
    return Number.isFinite(t[I.arrivalIn]) ? `${name} in ${fmt.duration(t[I.arrivalIn])}` : `Bound for the ${name}`
  }
  const b = burnIn(t)
  return Number.isFinite(b) ? `${name} window ${fmt.clock(b)}` : null
}

function Row({ label, value, dim }: { label: string; value: string; dim?: boolean }) {
  return (
    <div className={`row${dim ? ' dim' : ''}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  )
}

// Transfer shows the Hohmann plan to the destination (spec 4.7) and counts down
// to the window. Solo you pick the destination here; online the room votes on it.
export function Transfer({ client }: { client: SimClient }) {
  const t = client.t
  const net = client.online
  const target = t[I.target]
  const stage = t[I.transferPhase]
  const under = stage === TransferPhase.Coasting || stage === TransferPhase.Capture
  const burning = stage === TransferPhase.Burning
  const there = target > 0 && t[I.primary] === target
  const has = Number.isFinite(t[I.window])
  const deg = (r: number) => fmt.degrees(r)

  return (
    <div className="group transfer">
      <h3>Transfer{stage > 0 && <span className="dim">{STAGE[stage]}</span>}</h3>
      {net ? (
        <Row label="Destination" value={target ? destinationName(target) : 'Room has not agreed'} dim={!target} />
      ) : (
        <label className="row">
          <span className="label">Destination</span>
          <select
            className="inline-select"
            value={target}
            disabled={!client.canFly}
            onChange={(e) => {
              const id = Number(e.target.value)
              if (canVoteFor(id)) client.setTarget(id)
            }}
          >
            <option value={NO_DESTINATION}>None</option>
            {DESTINATIONS.map((d) => (
              <option key={d.id} value={d.id} disabled={!d.open}>{d.open ? d.name : `${d.name} (later)`}</option>
            ))}
          </select>
        </label>
      )}
      {target > 0 && under && <Row label="Arrival" value={fmt.duration(t[I.arrivalIn])} />}
      {burning && <Row label="Burn" value="Under way" />}
      {there && !under && <Row label="Status" value={`Orbiting the ${destinationName(target)}`} />}
      {target > 0 && !under && !burning && !there && (
        has ? (
          <>
            <Row label="Burn in" value={fmt.clock(burnIn(t))} />
            <Row label="Burn Δv" value={fmt.speed(t[I.transferDv])} />
            <Row label="Burn length" value={fmt.duration(t[I.burnTime])} />
            <Row label="Transfer time" value={fmt.duration(t[I.transferTime])} />
            <Row label="Phase angle" value={`${deg(t[I.phaseAngle])} → ${deg(t[I.phaseWant])}`} />
          </>
        ) : (
          <Row label="Window" value="From a circular orbit" dim />
        )
      )}
    </div>
  )
}
