import { useEffect, useRef } from 'react'
import * as THREE from 'three'
import type { SimClient } from '../sim/client'
import { I } from '../sim/layout'
import { toThree, view } from '../scene/view'

const dir = new THREE.Vector3()
const q = new THREE.Quaternion()
const narrow = typeof matchMedia === 'function' ? matchMedia('(max-width: 900px)') : null

function cssPx(name: string) {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0
}

// SunMarker points at the Sun in the map view. The Sun sits 1 AU away in a fixed
// direction, so from most map angles it is behind the camera or behind the planet;
// the tag shows where it is, and pins to the screen edge with an arrow when it is
// out of view.
export function SunMarker({ client }: { client: SimClient }) {
  const tag = useRef<HTMLDivElement>(null)
  const arrow = useRef<HTMLSpanElement>(null)
  const note = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    let raf = 0
    let bounds = { l: 0, r: 0, t: 0, b: 0, w: -1, h: -1 }
    const tick = () => {
      raf = requestAnimationFrame(tick)
      const el = tag.current
      const a = arrow.current
      const n = note.current
      if (!el || !a || !n) return
      const t = client.t
      const c = view.cam
      const sx = t[I.sunX], sy = t[I.sunY], sz = t[I.sunZ]
      // Hidden behind the planet: the ray from the camera toward the Sun hits it.
      const along = -(c[0] * sx + c[1] * sy + c[2] * sz)
      const miss2 = c[0] * c[0] + c[1] * c[1] + c[2] * c[2] - along * along
      const R = t[I.bodyRadius]
      const eclipsed = along > 0 && miss2 < R * R
      if (view.mode !== 'map' || !(sx || sy || sz)) {
        el.style.opacity = '0'
        return
      }
      const w = innerWidth, h = innerHeight
      if (w !== bounds.w || h !== bounds.h) {
        const side = narrow?.matches ? 16 : cssPx('--col-w') + 24
        bounds = { l: side, r: w - side, t: cssPx('--strip-h') + 48, b: h - cssPx('--band-h') - 24, w, h }
      }
      toThree(dir, sx, sy, sz).applyQuaternion(q.copy(view.quat).invert())
      const f = 1 / Math.tan(THREE.MathUtils.degToRad(view.fov) / 2)
      const ahead = dir.z < 0
      let x = 0, y = 0
      if (ahead) {
        x = ((dir.x / -dir.z) * f * (h / w) + 1) / 2 * w
        y = (1 - (dir.y / -dir.z) * f) / 2 * h
      }
      const inside = ahead && x > bounds.l && x < bounds.r && y > bounds.t && y < bounds.b
      if (inside) {
        a.style.display = 'none'
      } else {
        // Off screen: walk from the centre toward the Sun until the edge of the
        // free area between the panels.
        const cx = (bounds.l + bounds.r) / 2, cy = (bounds.t + bounds.b) / 2
        let dx = dir.x, dy = -dir.y
        if (Math.hypot(dx, dy) < 1e-6) dx = 1
        const k = Math.min(Math.abs((bounds.r - cx) / dx) || Infinity, Math.abs((bounds.b - cy) / dy) || Infinity)
        x = cx + dx * k
        y = cy + dy * k
        a.style.display = ''
        a.style.transform = `rotate(${Math.atan2(dy, dx).toFixed(3)}rad)`
      }
      el.style.opacity = '1'
      const text = eclipsed ? 'behind the planet' : '1 AU'
      if (n.textContent !== text) n.textContent = text
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, ${inside ? '-140%' : '-50%'})`
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [client])

  return (
    <div className="labels" aria-hidden="true">
      <div className="tag sun-tag" ref={tag} style={{ opacity: 0 }}>
        <span>Sun</span>
        <span className="value" ref={note}>1 AU</span>
        <span className="sun-arrow" ref={arrow}>
          <svg viewBox="0 0 10 10" width="10" height="10"><path d="M2 1.5 L7.5 5 L2 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
        </span>
      </div>
    </div>
  )
}
