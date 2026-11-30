import { Chip, Modal, Spinner, Table } from '@heroui/react'
import { useEffect, useState } from 'react'
import type { CheckRow, SimClient } from '../sim/client'
import { fixed } from '../format'

const num = (x: number) =>
  Math.abs(x) >= 1e5 || (Math.abs(x) < 0.01 && x !== 0) ? x.toExponential(4) : fixed(x, Math.abs(x) < 100 ? 3 : 1)

// Side by side table of every analytic value against what the integrator produced.
// It runs the same Validate() the Go test suite asserts, inside the browser.
export function ChecksPanel({ client, isOpen, onOpenChange }: {
  client: SimClient
  isOpen: boolean
  onOpenChange: (open: boolean) => void
}) {
  const [rows, setRows] = useState<CheckRow[] | null>(null)
  const [ms, setMs] = useState(0)

  useEffect(() => {
    if (!isOpen) return
    setRows(null)
    const id = window.setTimeout(() => {
      const t0 = performance.now()
      setRows(client.validate())
      setMs(performance.now() - t0)
    }, 80)
    return () => window.clearTimeout(id)
  }, [client, isOpen])

  const passed = rows?.filter((r) => r.pass).length ?? 0

  return (
    <Modal>
      <Modal.Backdrop isOpen={isOpen} onOpenChange={onOpenChange} variant="blur">
        <Modal.Container size="lg" scroll="inside">
          <Modal.Dialog aria-label="Physics checks" className="w-full sm:max-w-[920px]">
            <Modal.CloseTrigger />
            <Modal.Header>
              <Modal.Heading>Physics checks</Modal.Heading>
              <p className="text-sm text-muted">
                {rows ? `${passed} of ${rows.length} pass, ran in ${Math.round(ms)} ms in WebAssembly` : 'Running the validation suite…'}
              </p>
            </Modal.Header>
            <Modal.Body>
              {!rows ? (
                <div className="grid place-items-center py-12"><Spinner /></div>
              ) : (
                <>
                <ul className="checks-list m-0 flex list-none flex-col gap-3 p-0">
                  {rows.map((r, i) => (
                    <li key={`${r.group}-${r.name}`} className="flex flex-col gap-1">
                      {(i === 0 || rows[i - 1].group !== r.group) && <span className="caps mt-2 block">{r.group}</span>}
                      <div className="flex items-start justify-between gap-3">
                        <span className="text-sm">{r.name}</span>
                        <Chip size="sm" variant="soft" color={r.pass ? 'default' : 'danger'}>{r.pass ? 'Pass' : 'Fail'}</Chip>
                      </div>
                      <div className="row">
                        <span className="label">Analytic</span>
                        <span className="value">{r.limit ? `≤ ${num(r.expected)}` : num(r.expected)} <span className="text-muted">{r.unit}</span></span>
                      </div>
                      <div className="row">
                        <span className="label">Simulated</span>
                        <span className="value">{num(r.got)} <span className="text-muted">{r.unit}</span></span>
                      </div>
                      {!r.limit && (
                        <div className="row dim">
                          <span className="label">Error</span>
                          <span className="value">{fixed(r.relErr * 100, 4)}%</span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                <Table variant="secondary" className="checks-table">
                  <Table.ScrollContainer>
                    <Table.Content aria-label="Analytic against simulated">
                      <Table.Header>
                        <Table.Column isRowHeader>Check</Table.Column>
                        <Table.Column className="text-end">Analytic</Table.Column>
                        <Table.Column className="text-end">Simulated</Table.Column>
                        <Table.Column className="text-end">Error</Table.Column>
                        <Table.Column className="text-end">Result</Table.Column>
                      </Table.Header>
                      <Table.Body>
                        {rows.map((r, i) => (
                          <Table.Row key={`${r.group}-${r.name}`} id={`${r.group}-${r.name}`}>
                            <Table.Cell>
                              {(i === 0 || rows[i - 1].group !== r.group) && <span className="caps mb-1 block">{r.group}</span>}
                              {r.name}
                            </Table.Cell>
                            <Table.Cell className="value text-end whitespace-nowrap">
                              {r.limit ? `≤ ${num(r.expected)}` : num(r.expected)} <span className="text-muted">{r.unit}</span>
                            </Table.Cell>
                            <Table.Cell className="value text-end whitespace-nowrap">
                              {num(r.got)} <span className="text-muted">{r.unit}</span>
                            </Table.Cell>
                            <Table.Cell className="value text-end text-muted">{r.limit ? '' : `${fixed(r.relErr * 100, 4)}%`}</Table.Cell>
                            <Table.Cell className="text-end">
                              <Chip size="sm" variant="soft" color={r.pass ? 'default' : 'danger'}>{r.pass ? 'Pass' : 'Fail'}</Chip>
                            </Table.Cell>
                          </Table.Row>
                        ))}
                      </Table.Body>
                    </Table.Content>
                  </Table.ScrollContainer>
                </Table>
                </>
              )}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  )
}
