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
    <div className="motion" role="group" aria-label="Motion look">
      <button className={`text${on ? ' on' : ''}`} onClick={toggle} aria-pressed={on}>
        {on ? 'Motion on' : 'Look with phone'}
      </button>
      {on && <button className="text" onClick={recenterMotion}>Re-centre</button>}
      {error && <span className="motion-error">{error}</span>}
    </div>
  )
}
