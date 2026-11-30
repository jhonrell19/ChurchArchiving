'use client'
import { useId, useState } from 'react'
export { isValidApproximateDate } from '@/lib/approximateDate'

type Precision = 'year' | 'month' | 'day'
const precisionOf = (value: string): Precision =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? 'day' : /^\d{4}-\d{2}$/.test(value) ? 'month' : 'year'

/**
 * Approximate sacrament date for older parishioners: choose how much you
 * remember (year, month and year, or exact day) and pick it from a calendar
 * or year control. Never forces an invented exact date.
 */
export default function ApproximateDateInput({ label, value, onChange, today, required, className }: {
  label: string; value: string; onChange: (value: string) => void; today: string
  required?: boolean; className: string
}) {
  const id = useId()
  const [precision, setPrecision] = useState<Precision>(value ? precisionOf(value) : 'year')
  const thisYear = Number(today.slice(0, 4))
  const choose = (next: Precision) => {
    setPrecision(next)
    const year = value.slice(0, 4)
    onChange(next === 'year' ? year : next === 'month' && /^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : '')
  }
  return (
    <fieldset className="space-y-2">
      <legend className="text-[15px] font-medium text-slate-800">{label}{required ? ' *' : ' (optional)'}</legend>
      <div role="radiogroup" aria-label={`How much of the ${label.toLowerCase()} do you know?`} className="flex flex-wrap gap-2">
        {([['year', 'Year only'], ['month', 'Month and year'], ['day', 'Exact date']] as const).map(([key, text]) => (
          <label key={key} className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-[15px] ${
            precision === key ? 'border-slate-700 bg-slate-100 font-semibold' : 'border-slate-300'}`}>
            <input type="radio" name={id} className="h-4 w-4" checked={precision === key} onChange={() => choose(key)} />
            {text}
          </label>
        ))}
      </div>
      {precision === 'year' && (
        <input aria-label={`${label}, year`} type="number" inputMode="numeric" min={1850} max={thisYear}
          placeholder="e.g. 1990" required={required} className={className}
          value={value.slice(0, 4)} onChange={e => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))} />
      )}
      {precision === 'month' && (
        <input aria-label={`${label}, month and year`} type="month" min="1850-01" max={today.slice(0, 7)}
          required={required} className={className} value={/^\d{4}-\d{2}/.test(value) ? value.slice(0, 7) : ''}
          onChange={e => onChange(e.target.value)} />
      )}
      {precision === 'day' && (
        <input aria-label={`${label}, exact date`} type="date" min="1850-01-01" max={today}
          required={required} className={className} value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
          onChange={e => onChange(e.target.value)} />
      )}
    </fieldset>
  )
}
