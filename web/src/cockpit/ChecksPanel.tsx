import { useEffect, useState } from 'react'
import type { CheckRow, SimClient } from '../sim/client'
import { fixed } from '../format'

const num = (x: number) =>
  Math.abs(x) >= 1e5 || (Math.abs(x) < 0.01 && x !== 0) ? x.toExponential(4) : fixed(x, Math.abs(x) < 100 ? 3 : 1)

// Side by side table of every analytic value against what the integrator produced.
// It runs the same Validate() the Go test suite asserts, inside the browser.
export function ChecksPanel({ client, onClose }: { client: SimClient; onClose: () => void }) {
  const [rows, setRows] = useState<CheckRow[] | null>(null)
  const [ms, setMs] = useState(0)

  useEffect(() => {
    const id = window.setTimeout(() => {
      const t0 = performance.now()
      setRows(client.validate())
      setMs(performance.now() - t0)
    }, 50)
    return () => window.clearTimeout(id)
  }, [client])

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', esc)
    return () => window.removeEventListener('keydown', esc)
  }, [onClose])

  const passed = rows?.filter((r) => r.pass).length ?? 0
  let group = ''

  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="dialog" role="dialog" aria-label="Physics checks">
        <header className="dialog-head">
          <div>
            <h2>Physics checks</h2>
            <p className="muted">
              {rows ? `${passed} of ${rows.length} pass, ran in ${Math.round(ms)} ms in WebAssembly` : 'Running the validation suite…'}
            </p>
          </div>
          <button className="btn" onClick={onClose}>Close</button>
        </header>
        {rows && (
          <div className="table-wrap">
            <table className="checks">
              <thead>
                <tr>
                  <th>Check</th>
                  <th className="num">Analytic</th>
                  <th className="num">Simulated</th>
                  <th className="num">Error</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.flatMap((r) => {
                  const out = []
                  if (r.group !== group) {
                    group = r.group
                    out.push(
                      <tr key={`g-${group}`} className="group">
                        <td colSpan={5}>{group}</td>
                      </tr>,
                    )
                  }
                  out.push(
                    <tr key={`${r.group}-${r.name}`}>
                      <td>{r.name}</td>
                      <td className="num">{r.limit ? `≤ ${num(r.expected)}` : num(r.expected)} <span className="muted">{r.unit}</span></td>
                      <td className="num">{num(r.got)} <span className="muted">{r.unit}</span></td>
                      <td className="num muted">{r.limit ? '' : `${fixed(r.relErr * 100, 4)}%`}</td>
                      <td className={r.pass ? 'status' : 'status bad'}>{r.pass ? 'pass' : 'fail'}</td>
                    </tr>,
                  )
                  return out
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
