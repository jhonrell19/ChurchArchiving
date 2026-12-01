'use client'

import {
  CIVIL_STATUS_OPTIONS, SEX_OPTIONS, earliestBirthDate, latestBirthDate, sanitizeAddress,
  type MemberDetails,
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

/** Birth date, sex, civil status and address, shared by email and Google registration. */
export default function MemberDetailsFields({
  value, onChange, errors = {}, inputClass, idPrefix,
  gridClass = 'portal-auth-name-grid', labelClass,
}: Props) {
  const set = (key: keyof MemberDetails, text: string) => onChange({ ...value, [key]: text })
  const id = (key: string) => `${idPrefix}-${key}`
  const describe = (key: keyof MemberDetails) => errors[key] ? id(key) + '-error' : undefined
  const err = (key: keyof MemberDetails) => errors[key]
    ? <span id={id(key) + '-error'} className="block text-sm font-normal text-red-700">{errors[key]}</span> : null

  return <fieldset className="contents">
    <legend className="sr-only">Personal details</legend>
    <div className={gridClass}>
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
    <label htmlFor={id('civil')} className={labelClass}>Civil status *
      <select className={inputClass} id={id('civil')} required value={value.civilStatus}
        aria-invalid={!!errors.civilStatus || undefined} aria-describedby={describe('civilStatus')}
        onChange={e => set('civilStatus', e.target.value)}>
        <option value="">Select…</option>
        {CIVIL_STATUS_OPTIONS.map(option => <option key={option}>{option}</option>)}
      </select>
      {err('civilStatus')}
    </label>
    <label htmlFor={id('street')} className={labelClass}>House no. and street *
      <input className={inputClass} id={id('street')} required autoComplete="address-line1" maxLength={120}
        placeholder="e.g. 12 Rizal St." value={value.addressLine}
        aria-invalid={!!errors.addressLine || undefined} aria-describedby={describe('addressLine')}
        onChange={e => set('addressLine', sanitizeAddress(e.target.value))}/>
      {err('addressLine')}
    </label>
    <div className={gridClass}>
      <label htmlFor={id('barangay')} className={labelClass}>Barangay *
        <input className={inputClass} id={id('barangay')} required maxLength={80} value={value.barangay}
          aria-invalid={!!errors.barangay || undefined} aria-describedby={describe('barangay')}
          onChange={e => set('barangay', sanitizeAddress(e.target.value))}/>
        {err('barangay')}
      </label>
      <label htmlFor={id('town')} className={labelClass}>Municipality / city *
        <input className={inputClass} id={id('town')} required autoComplete="address-level2" maxLength={80} value={value.municipality}
          aria-invalid={!!errors.municipality || undefined} aria-describedby={describe('municipality')}
          onChange={e => set('municipality', sanitizeAddress(e.target.value))}/>
        {err('municipality')}
      </label>
    </div>
    <label htmlFor={id('province')} className={labelClass}>Province *
      <input className={inputClass} id={id('province')} required autoComplete="address-level1" maxLength={80} value={value.province}
        aria-invalid={!!errors.province || undefined} aria-describedby={describe('province')}
        onChange={e => set('province', sanitizeAddress(e.target.value))}/>
      {err('province')}
    </label>
  </fieldset>
}
