import { Alert, Button, ToggleButton, ToggleButtonGroup } from '@heroui/react'
import { useEffect, useRef } from 'react'
import * as fmt from '../format'
import type { NetClient } from '../net/NetClient'
import { useSim } from '../scene/Rocket'
import { labels } from '../scene/labels'
import { CREW_SEATS, DESTINATIONS, destinationName, NO_DESTINATION } from '../net/protocol'
import { Phase } from '../sim/layout'
import { Panel } from './ui'
import { VoiceDot, VoicePanel } from './Voice'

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
export function Crew({ client, bare }: { client: NetClient; bare?: boolean }) {
  useSim(client)
  const vessels = [...new Set(client.roster.map((r) => r.vessel))].sort((a, b) => a - b)
  const me = client.me()
  const body = (
    <>
      {client.status === 'connecting' && <p className="text-xs text-muted">Connecting…</p>}
      <div className="flex flex-col gap-1">
        {vessels.map((id) => {
          const crew = client.crewOf(id)
          const mine = id === client.vessel
          const head = crew[0]
          return (
            <div key={id} className={`rounded-md px-2 py-1.5 ${mine ? 'bg-default' : ''}`}>
              <div className="flex items-baseline justify-between gap-3 text-sm font-medium">
                <span>{client.presets[head.preset]?.name}</span>
                <span className="text-xs font-normal text-muted">{PHASE[head.phase] ?? ''} · {crew.length}/{CREW_SEATS}</span>
              </div>
              <ul className="mt-1 flex flex-col gap-0.5">
                {crew.map((r) => (
                  <li key={r.slot} className="flex justify-between gap-3 text-[13px]">
                    <span className="flex items-center">
                      {r.voice && <VoiceDot client={client} slot={r.slot} />}
                      {r.name}{r.slot === client.slot && <span className="text-muted">&nbsp;(you)</span>}
                    </span>
                    <span className="text-xs text-muted">
                      {r.commander ? 'Commander' : `Seat ${r.seat + 1}`} · {r.vote ? destinationName(r.vote) : 'No vote'}
                    </span>
                  </li>
                ))}
              </ul>
              {client.canBoard(id) && <Button size="sm" variant="ghost" className="mt-1" onPress={() => client.board(id)}>Take a seat</Button>}
              {mine && crew.length > 1 && head.phase === Phase.Prelaunch && me && (
                <Button size="sm" variant="ghost" className="mt-1" onPress={() => client.stepOut()}>
                  {me.commander ? 'Hand over and leave' : 'Back to my rocket'}
                </Button>
              )}
            </div>
          )
        })}
      </div>
      <div className="mt-2 border-t border-border pt-2.5">
        <VoicePanel client={client} />
      </div>
      {client.error && (
        <Alert status="danger" className="mt-2">
          <Alert.Content><Alert.Description>{client.error}</Alert.Description></Alert.Content>
        </Alert>
      )}
    </>
  )
  if (bare) return body
  return <Panel title={`Room ${client.room || '…'}`} aside={`${client.roster.length}/8`}>{body}</Panel>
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
    <div className="flex flex-col gap-2">
      <span className="caps">Destination</span>
      <ToggleButtonGroup
        aria-label="Vote for a destination"
        selectionMode="single"
        size="sm"
        fullWidth
        selectedKeys={mine ? [String(mine)] : []}
        onSelectionChange={(keys) => {
          const k = [...keys][0]
          client.vote(k === undefined ? NO_DESTINATION : Number(k))
        }}
      >
        {DESTINATIONS.map((d) => (
          <ToggleButton key={d.id} id={String(d.id)} isDisabled={!d.open}>
            {d.open ? d.name : `${d.name} (later)`}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <p className={`text-xs ${client.roomTarget ? 'font-medium' : 'text-muted'}`}>{status}</p>
    </div>
  )
}
