import { Button, Card, ToggleButton } from '@heroui/react'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { disableMotion, enableMotion, motion, motionSupported, recenterMotion } from '../scene/motion'
import { getMode, subscribeMode } from '../scene/view'

// MotionLook is the phone-only switch for looking around the cockpit by moving
// the phone. It only shows inside the cockpit on touch screens.
export function MotionLook() {
  const mode = useSyncExternalStore(subscribeMode, getMode)
  const [on, setOn] = useState(motion.on)
  const [error, setError] = useState<string | null>(null)
  const inside = mode === 'cockpit'

  useEffect(() => {
    if (!inside && motion.on) {
      disableMotion()
      setOn(false)
    }
  }, [inside])

  if (!inside || !motionSupported()) return null

  const toggle = async () => {
    setError(null)
    if (on) {
      disableMotion()
      setOn(false)
      return
    }
    if (!window.isSecureContext) {
      setError('Motion needs the https:// address')
      return
    }
    const ok = await enableMotion()
    setOn(ok)
    if (!ok) setError('Motion sensors were not allowed')
  }

  return (
    <Card className="motion glass flex-row items-center gap-1 p-1" role="group" aria-label="Motion look">
      <ToggleButton size="sm" variant="ghost" isSelected={on} onChange={() => void toggle()}>
        {on ? 'Motion on' : 'Look with phone'}
      </ToggleButton>
      {on && <Button size="sm" variant="ghost" onPress={recenterMotion}>Re-centre</Button>}
      {error && <span className="px-2 text-xs text-muted">{error}</span>}
    </Card>
  )
}
