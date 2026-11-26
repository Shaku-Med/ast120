import { useEffect, useRef } from 'react'
import * as fmt from '../format'
import type { NetClient } from '../net/NetClient'
import { useSim } from '../scene/Rocket'
import { labels } from '../scene/labels'
import { CREW_SEATS, DESTINATIONS, destinationName, NO_DESTINATION } from '../net/protocol'
import { Phase } from '../sim/layout'

// Name tags over other pilots' vessels. Positions come from the scene each frame;
// this only moves the elements, so React does not re-render at frame rate.
export function Labels({ client }: { client: NetClient }) {
  useSim(client)
  const refs = useRef(new Map<number, HTMLDivElement>())
  const dist = useRef(new Map<number, HTMLSpanElement>())

  useEffect(() => {
    let raf = 0
    const tick = () => {
      for (const [slot, el] of refs.current) {
        const s = labels.get(slot)
        if (!s || !s.visible) {
          el.style.opacity = '0'
          continue
        }
        el.style.opacity = '1'
        // Keep the tag on screen when the vessel sits near an edge.
        const x = Math.max(56, Math.min(innerWidth - 56, s.x))
        const y = Math.max(96, s.y - 18)
        el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`
        const d = dist.current.get(slot)
        if (d) d.textContent = fmt.distance(s.distance)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="labels" aria-hidden="true">
      {client.others.map((o) => (
        <div
          key={o.slot}
          className="tag"
          ref={(el) => {
            if (el) refs.current.set(o.slot, el)
            else refs.current.delete(o.slot)
          }}
        >
          <span>{o.name}</span>
          <span
            className="value"
            ref={(el) => {
              if (el) dist.current.set(o.slot, el)
              else dist.current.delete(o.slot)
            }}
          />
        </div>
      ))}
    </div>
  )
}

const PHASE = ['On the pad', 'Counting down', 'Flying', 'Ended']

// Crew lists the room by rocket. While both rockets sit on the pad you can take
// a free seat in someone else's, or step back out to your own.
export function Crew({ client }: { client: NetClient }) {
  useSim(client)
  const vessels = [...new Set(client.roster.map((r) => r.vessel))].sort((a, b) => a - b)
  const me = client.me()
  return (
    <div className="group crew">
      <h3>Room {client.room || '…'}<span className="dim">{client.roster.length}/8</span></h3>
      {client.status === 'connecting' && <div className="row dim"><span className="label">Connecting…</span></div>}
      {vessels.map((id) => {
        const crew = client.crewOf(id)
        const mine = id === client.vessel
        const head = crew[0]
        return (
          <div key={id} className={`ship${mine ? ' me' : ''}`}>
            <div className="ship-head">
              <span>{client.presets[head.preset]?.name}</span>
              <span className="label">{PHASE[head.phase] ?? ''} · {crew.length}/{CREW_SEATS}</span>
            </div>
            <ul className="seats">
              {crew.map((r) => (
                <li key={r.slot}>
                  <span>{r.name}{r.slot === client.slot && <span className="dim"> (you)</span>}</span>
                  <span className="label">
                    {r.commander ? 'Commander' : `Seat ${r.seat + 1}`} · {r.vote ? destinationName(r.vote) : 'No vote'}
                  </span>
                </li>
              ))}
            </ul>
            {client.canBoard(id) && <button className="text" onClick={() => client.board(id)}>Take a seat</button>}
            {mine && crew.length > 1 && head.phase === Phase.Prelaunch && me && (
              <button className="text" onClick={() => client.stepOut()}>{me.commander ? 'Hand over and leave' : 'Back to my rocket'}</button>
            )}
          </div>
        )
      })}
      {client.error && <p className="error">{client.error}</p>}
    </div>
  )
}

// Destination is the room's vote. Each person picks one; the room has a target
// only once every person in it picked the same place.
export function Destination({ client }: { client: NetClient }) {
  useSim(client)
  const mine = client.myVote()
  const total = client.roster.length
  const status = client.roomTarget
    ? `Everyone agreed on the ${destinationName(client.roomTarget)}`
    : mine
      ? `${client.roster.filter((r) => r.vote === mine).length} of ${total} picked the ${destinationName(mine)}`
      : 'No destination yet'
  return (
    <div className="group destination">
      <h3>Destination</h3>
      <div className="keys" role="radiogroup" aria-label="Vote for a destination">
        {DESTINATIONS.map((d) => (
          <button
            key={d.id}
            role="radio"
            aria-checked={mine === d.id}
            className={mine === d.id ? 'on' : ''}
            disabled={!d.open}
            onClick={() => client.vote(mine === d.id ? NO_DESTINATION : d.id)}
          >
            {d.name}
            {!d.open && <span className="dim">later</span>}
          </button>
        ))}
      </div>
      <p className={client.roomTarget ? 'agreed' : 'dim'}>{status}</p>
    </div>
  )
}
