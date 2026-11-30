import { Button, Description, FieldError, Form, Input, Label, Modal, TextField } from '@heroui/react'
import { useRef, useState, type FormEvent } from 'react'
import type { JoinOptions } from '../net/NetClient'
import { NAME_RE, ROOM_RE } from '../net/protocol'
import type { Preset } from '../sim/client'
import { Picker } from './ui'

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
    <Modal>
      <Modal.Backdrop isOpen onOpenChange={(open) => !open && onClose()}>
        <Modal.Container size="sm">
          <Modal.Dialog aria-label="Join a room">
            {/* Typing a callsign must not fly the rocket. */}
            <div className="contents" onKeyDown={(e) => e.key !== 'Escape' && e.stopPropagation()}>
              <Form className="contents" onSubmit={submit} validationBehavior="aria">
                <Modal.Header>
                  <div className="flex items-baseline justify-between">
                    <span className="brand">Orbital</span>
                    <span className="text-xs text-muted">AST120 range</span>
                  </div>
                  <Modal.Heading className="mt-3">Join a room</Modal.Heading>
                  <p className="text-sm text-muted">Same room, same clock. Everyone launches from their own pad.</p>
                </Modal.Header>
                <Modal.Body className="flex flex-col gap-4">
                  <TextField value={name} onChange={setName} maxLength={20} autoFocus autoComplete="nickname" isInvalid={touched && !nameOk}>
                    <Label>Callsign</Label>
                    <Input />
                    <FieldError>2 to 20 letters, digits, spaces, dots, dashes or underscores.</FieldError>
                  </TextField>
                  <TextField
                    value={room} onChange={(v) => setRoom(v.toLowerCase())} maxLength={16} autoComplete="off" spellCheck="false"
                    isInvalid={touched && !roomOk}
                  >
                    <Label>Room</Label>
                    <Input />
                    {touched && !roomOk
                      ? <FieldError>Up to 16 lowercase letters, digits or dashes.</FieldError>
                      : <Description>Give classmates the same room name.</Description>}
                  </TextField>
                  <Picker
                    label="Vessel"
                    value={String(vessel)}
                    options={presets.map((p, i) => ({ id: String(i), label: p.name }))}
                    onChange={(id) => setVessel(Number(id))}
                  />
                </Modal.Body>
                <Modal.Footer>
                  <Button variant="ghost" onPress={onClose}>{first ? 'Fly solo' : 'Cancel'}</Button>
                  <Button type="submit" variant="primary">Join room</Button>
                </Modal.Footer>
              </Form>
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  )
}
