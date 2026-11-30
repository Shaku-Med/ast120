import { Chip } from '@heroui/react'
import * as fmt from '../format'
import type { SimClient } from '../sim/client'
import { Phase } from '../sim/layout'
import { Panel, Row } from './ui'

// Results is the experiment's answer: what the tanks held, where the Δv went,
// and how the flight ended. Losses are integrated step by step in Go.
export function Results({ client }: { client: SimClient }) {
  if (client.online) return null
  const r = client.report()
  if (!r || r.phase < Phase.Flying) return null
  const crashed = r.phase === Phase.Ended && r.impactSpeed > 12
  const outcome = r.inOrbit ? 'In orbit' : crashed ? 'Crashed' : r.phase === Phase.Ended ? 'Landed' : 'Flying'
  const gained = Math.max(0, r.deltaVSpent - r.dragLoss - r.gravityLoss)
  return (
    <Panel
      title="Results"
      aside={<Chip size="sm" variant={r.inOrbit ? 'primary' : 'soft'} color={crashed ? 'danger' : 'default'}>{outcome}</Chip>}
    >
      <Row label="Δv in the tanks" value={fmt.speed(r.deltaVBudget)} />
      <Row label="Δv spent" value={fmt.speed(r.deltaVSpent)} />
      <Row label="Lost to drag" value={fmt.speed(r.dragLoss)} />
      <Row label="Lost to gravity" value={fmt.speed(r.gravityLoss)} />
      <Row label="Speed and steering" value={fmt.speed(gained)} />
      <Row label="Highest point" value={fmt.distance(r.maxAltitude)} />
      <Row label="Max Q" value={fmt.pressure(r.maxQ)} />
      {crashed && <Row label="Impact speed" value={fmt.speed(r.impactSpeed)} />}
    </Panel>
  )
}
