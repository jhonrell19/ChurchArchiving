'use client'
import OfficeHeading from '@/components/OfficeHeading'
import { useEffect, useState } from 'react'

import { ReportChart } from './ReportChart'
import SupervisorReports from './SupervisorReports'

type Row = { month: string, type: string, channel: string, status: string, requests: number, collected: number }
const CHANNELS: Record<string, string> = { online: 'Online', walk_in: 'Walk-in', imported: 'Historical' }
const money = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })

export default function ReportView({ officeHome, supervisor }: { officeHome: string, supervisor:boolean }) {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [state, setState] = useState('Loading report…')
  const [refresh, setRefresh] = useState(0)
  // Exports hold one thing: the monthly summary or the request list.
  const [part, setPart] = useState<'summary' | 'list'>('summary')
  const endpoint = '/api/backend/api/reports/certificates?' + query
  useEffect(() => {
    const controller = new AbortController()
    setState('Loading report…')
    fetch(endpoint, { signal: controller.signal, cache: 'no-store' }).then(async r => {
      const data = await r.json()
      if (!r.ok) throw Error(data.error || 'Report unavailable.')
      if (!controller.signal.aborted) { setRows(data.rows); setState('') }
    }).catch(e => { if (!controller.signal.aborted) setState(e.message) })
    return () => controller.abort()
  }, [endpoint, refresh])
  const types = ['baptismal', 'confirmation', 'marriage']
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  const byPayment = new URLSearchParams(query).get('basis') === 'paid'
  const chartTitle = byPayment ? 'Collections by certificate (PHP)' : 'Requests by certificate'
  const categories = new Map<string, number>()
  for (const row of rows) categories.set(row.type, (categories.get(row.type) || 0) + (byPayment ? row.collected : row.requests))
  return <main className={'office-page parish-workspace' + (officeHome==='/admin'?' administration-photo':'')}>
    <OfficeHeading title="Certificate activity" home={officeHome}/>
    <p>Choose the request date or the recorded payment date. Payment totals include cash and verified PayPal payments. Entries without a payment date are excluded from the payment-date view.</p>
    {/* Filters apply as soon as a value changes; there is no Apply button. */}
    <form className="parish-filters" onSubmit={e => e.preventDefault()} onChange={e => {
      const form = e.currentTarget
      if (!form.checkValidity()) return
      const params = new URLSearchParams()
      for (const [key, value] of new FormData(form)) if (value) params.set(key, String(value))
      setQuery(params.toString()); setRefresh(n => n + 1)
    }}>
      <label>Group by<select name="basis"><option value="created">Request date</option><option value="paid">Payment date</option></select></label>
      <label>From<input required name="from" type="date" defaultValue={today.slice(0, 8) + '01'} /></label>
      <label>Through<input required name="to" type="date" defaultValue={today} /></label>
      <label>Certificate<select name="type"><option value="">All types</option>{types.map(t => <option key={t} value={t}>{t[0].toUpperCase() + t.slice(1)}</option>)}</select></label>
      <label>Channel<select name="channel"><option value="">All channels</option><option value="online">Online</option><option value="walk_in">Walk-in</option></select></label>
      <label>Status<select name="status"><option value="">All statuses</option>{['Pending','Approved','Rejected','Ready','Released'].map(s => <option key={s}>{s}</option>)}</select></label>
      <label>Payment<select name="method"><option value="">All methods</option><option value="CASH">Cash</option><option value="PAYPAL_LIVE">PayPal</option></select></label>
    </form>
    {state ? <p role="status">{state}</p> : <>
      <section className="parish-metrics"><div>Requests<strong>{rows.reduce((v,r) => v+r.requests,0)}</strong></div><div>Collected<strong>{money.format(rows.reduce((v,r) => v+r.collected,0))}</strong></div></section>
      {rows.length ? <>
        <ReportChart title={chartTitle} currency={byPayment} values={Array.from(categories,([label,value])=>({label,value}))}/>
        <h2>Breakdown</h2>
        <div className="parish-filters" role="group" aria-label="Export">
          <label>Export<select value={part} onChange={e => setPart(e.target.value === 'list' ? 'list' : 'summary')}>
            <option value="summary">Monthly summary</option>
            <option value="list">Request list only</option>
          </select></label>
          <p className="self-end"><a href={endpoint+'&part='+part+'&format=pdf'}>Download PDF</a> · <a href={endpoint+'&part='+part+'&format=xlsx'}>Download Excel</a></p>
        </div>
        <div className="overflow-x-auto"><table><thead><tr>{['Month','Certificate','Channel','Status','Requests','Collected'].map(c => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map(r => <tr key={[r.month,r.type,r.channel,r.status].join('|')}><td>{r.month}</td><td>{r.type}</td><td>{CHANNELS[r.channel] ?? r.channel}</td><td>{r.status}</td><td>{r.requests}</td><td>{money.format(r.collected)}</td></tr>)}</tbody></table></div>
      </> : <p>No requests match these filters.</p>}
    </>}
    {supervisor && <SupervisorReports/>}
  </main>
}
