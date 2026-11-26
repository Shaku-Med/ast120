import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { JoinOptions } from '../net/NetClient'
import { NAME_RE, ROOM_RE } from '../net/protocol'
import type { Preset } from '../sim/client'

const STORE = 'orbital.lobby'

export function savedPilot(): { name: string; room: string } {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STORE) ?? '{}')
    const o = (typeof v === 'object' && v) || {}
    const name = typeof (o as { name?: unknown }).name === 'string' ? (o as { name: string }).name : ''
    const room = typeof (o as { room?: unknown }).room === 'string' ? (o as { room: string }).room : ''
    return { name: NAME_RE.test(name) ? name : '', room: ROOM_RE.test(room) ? room : 'ast120' }
  } catch {
    return { name: '', room: 'ast120' }
  }
}

export function Lobby({ presets, preset, onJoin, onClose, first }: {
  first: boolean
  presets: Preset[]
  preset: number
  onJoin: (o: JoinOptions) => void
  onClose: () => void
}) {
  const start = useRef(savedPilot()).current
  const [name, setName] = useState(start.name)
  const [room, setRoom] = useState(start.room)
  const [vessel, setVessel] = useState(preset)
  const [touched, setTouched] = useState(false)
  const nameOk = NAME_RE.test(name)
  const roomOk = ROOM_RE.test(room)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (!nameOk || !roomOk) return
    try {
      localStorage.setItem(STORE, JSON.stringify({ name, room }))
    } catch {
      // Private mode; nothing to remember.
    }
    onJoin({ name, room, preset: vessel })
  }

  return (
    <div className="overlay lobby-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="sheet lobby" onSubmit={submit} onKeyDown={(e) => {
        // Typing a callsign must not fly the rocket.
        e.stopPropagation()
        if (e.key === 'Escape') onClose()
      }} noValidate>
        <header className="lobby-head">
          <span className="wordmark">Orbital</span>
          <span className="dim">AST120 range</span>
        </header>
        <p>Pick a callsign and a room. Same room, same clock; everyone launches from their own pad.</p>
        <div className="field">
          <label htmlFor="lobby-name">Callsign</label>
          <input
            id="lobby-name" className="input" value={name} maxLength={20} autoFocus autoComplete="nickname"
            onChange={(e) => setName(e.target.value)} aria-invalid={touched && !nameOk}
          />
          {touched && !nameOk && <span className="bad">2 to 20 letters, digits, spaces, dots, dashes or underscores.</span>}
        </div>
        <div className="field">
          <label htmlFor="lobby-room">Room</label>
          <input
            id="lobby-room" className="input" value={room} maxLength={16} autoComplete="off" spellCheck={false}
            onChange={(e) => setRoom(e.target.value.toLowerCase())} aria-invalid={touched && !roomOk}
          />
          {touched && !roomOk
            ? <span className="bad">Up to 16 lowercase letters, digits or dashes.</span>
            : <span className="hint">Give classmates the same room name.</span>}
        </div>
        <div className="field">
          <label htmlFor="lobby-vessel">Vessel</label>
          <select id="lobby-vessel" className="select" value={vessel} onChange={(e) => setVessel(Number(e.target.value))}>
            {presets.map((p, i) => <option key={p.name} value={i}>{p.name}</option>)}
          </select>
        </div>
        <div className="actions">
          <button type="button" className="text" onClick={onClose}>{first ? 'Fly solo' : 'Cancel'}</button>
          <button type="submit" className="go">Join room</button>
        </div>
      </form>
    </div>
  )
}
