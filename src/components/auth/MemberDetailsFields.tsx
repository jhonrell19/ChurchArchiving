'use client'

import {
  SEX_OPTIONS, earliestBirthDate, latestBirthDate, type MemberDetails,
} from '@/lib/memberDetails'

type Props = {
  value: MemberDetails
  onChange: (next: MemberDetails) => void
  errors?: Partial<Record<keyof MemberDetails, string>>
  inputClass: string
  idPrefix: string
  gridClass?: string
  labelClass?: string
}

/** Birth date and sex, shared by email and Google registration. */
export default function MemberDetailsFields({
  value, onChange, errors = {}, inputClass, idPrefix,
  gridClass = 'portal-auth-name-grid', labelClass,
}: Props) {
  const set = (key: keyof MemberDetails, text: string) => onChange({ ...value, [key]: text })
  const id = (key: string) => `${idPrefix}-${key}`
  const describe = (key: keyof MemberDetails) => errors[key] ? id(key) + '-error' : undefined
  const err = (key: keyof MemberDetails) => errors[key]
    ? <span id={id(key) + '-error'} className="block text-sm font-normal text-red-700">{errors[key]}</span> : null

  return <div className={gridClass}>
    <label htmlFor={id('birth')} className={labelClass}>Birth date *
      <input className={inputClass} id={id('birth')} type="date" required autoComplete="bday"
        min={earliestBirthDate()} max={latestBirthDate()} value={value.birthDate}
        aria-invalid={!!errors.birthDate || undefined} aria-describedby={describe('birthDate')}
        onChange={e => set('birthDate', e.target.value)}/>
      {err('birthDate')}
    </label>
    <label htmlFor={id('sex')} className={labelClass}>Sex *
      <select className={inputClass} id={id('sex')} required value={value.sex}
        aria-invalid={!!errors.sex || undefined} aria-describedby={describe('sex')}
        onChange={e => set('sex', e.target.value)}>
        <option value="">Select…</option>
        {SEX_OPTIONS.map(option => <option key={option}>{option}</option>)}
      </select>
      {err('sex')}
    </label>
  </div>
}
