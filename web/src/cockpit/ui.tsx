import { Card, Label, ListBox, NumberField, Select } from '@heroui/react'
import type { Key, ReactNode } from 'react'

export function Row({ label, value, dim }: { label: ReactNode; value: ReactNode; dim?: boolean }) {
  return (
    <div className={`row${dim ? ' dim' : ''}`}>
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  )
}

// Panel is one instrument group: a translucent card with a small caps title.
export function Panel({ title, aside, children, className = '' }: {
  title: ReactNode
  aside?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <Card className={`glass gap-1 p-3 ${className}`}>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <span className="caps">{title}</span>
        {aside && <span className="truncate text-xs text-muted">{aside}</span>}
      </div>
      {children}
    </Card>
  )
}

export interface Option {
  id: string
  label: string
  disabled?: boolean
}

export function Picker({ label, value, options, onChange, isDisabled, hideLabel, className, variant }: {
  label: string
  value: string
  options: Option[]
  onChange: (id: string) => void
  isDisabled?: boolean
  hideLabel?: boolean
  className?: string
  variant?: 'primary' | 'secondary'
}) {
  return (
    <Select
      className={className}
      value={value}
      variant={variant}
      isDisabled={isDisabled}
      aria-label={hideLabel ? label : undefined}
      disabledKeys={options.filter((o) => o.disabled).map((o) => o.id)}
      onChange={(k: Key | Key[] | null) => {
        if (k !== null && !Array.isArray(k)) onChange(String(k))
      }}
    >
      {!hideLabel && <Label>{label}</Label>}
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map((o) => (
            <ListBox.Item key={o.id} id={o.id} textValue={o.label}>
              {o.label}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

// Field is a labelled number input with steppers. Values outside min..max are
// clamped by the field itself; the Go side checks them again.
export function Field({ label, unit, value, onChange, min, max, step, digits = 2, isDisabled }: {
  label: string
  unit?: string
  value: number
  onChange: (v: number) => void
  min: number
  max: number
  step?: number
  digits?: number
  isDisabled?: boolean
}) {
  return (
    <NumberField
      isDisabled={isDisabled}
      value={value}
      minValue={min}
      maxValue={max}
      step={step}
      formatOptions={{ maximumFractionDigits: digits }}
      onChange={(v) => Number.isFinite(v) && onChange(v)}
    >
      <Label>{unit ? `${label} (${unit})` : label}</Label>
      <NumberField.Group>
        <NumberField.DecrementButton />
        <NumberField.Input />
        <NumberField.IncrementButton />
      </NumberField.Group>
    </NumberField>
  )
}
