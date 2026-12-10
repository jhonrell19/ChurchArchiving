'use client'
import { useEffect, useRef } from 'react'

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven',
  'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

function below1000(n: number): string {
  const parts: string[] = []
  if (n >= 100) { parts.push(ONES[Math.floor(n / 100)] + ' Hundred'); n %= 100 }
  if (n >= 20) { parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '')); n = 0 }
  if (n > 0) parts.push(ONES[n])
  return parts.join(' ')
}

/** 1250.5 -> "One Thousand Two Hundred Fifty Pesos and 50/100" */
export function pesosInWords(amount: number): string {
  const whole = Math.floor(Math.max(0, amount))
  const cents = Math.round((Math.max(0, amount) - whole) * 100)
  let n = whole
  const groups: string[] = []
  for (const [size, label] of [[1_000_000, 'Million'], [1000, 'Thousand']] as const) {
    if (n >= size) { groups.push(below1000(Math.floor(n / size)) + ' ' + label); n %= size }
  }
  if (n > 0) groups.push(below1000(n))
  const words = (groups.join(' ') || 'Zero') + (whole === 1 ? ' Peso' : ' Pesos')
  return cents ? `${words} and ${String(cents).padStart(2, '0')}/100` : `${words} Only`
}

export type ReceiptData = {
  number: string
  date: string
  receivedFrom: string
  amount: number
  paymentFor: string
  paymentForLine2?: string
}

const peso = (n: number) => n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** The parish's Ecclesiastical Receipt, filled in. Field positions follow the printed form. */
export function ReceiptSheet({ data }: { data: ReceiptData }) {
  const words = pesosInWords(data.amount)
  const split = words.length > 38 ? words.lastIndexOf(' ', 38) : -1
  const field = 'absolute whitespace-nowrap overflow-hidden text-ellipsis font-serif text-[#14205a]'
  return (
    <div className="receipt-sheet mx-auto w-full max-w-[800px] bg-white text-black">
      <div className="relative w-full" style={{ aspectRatio: '1600 / 916', containerType: 'inline-size' }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- static print template */}
        <img src="/receipt/ecclesiastical-receipt.jpg" alt="" className="absolute inset-0 h-full w-full" draggable={false} />
        <span className={field} style={{ left: '31%', top: '15%', width: '48%', fontSize: '2.6cqw' }}>Our Lady of Assumption, Maragondon, Cavite</span>
        <span className={field} style={{ left: '7.5%', top: '30.5%', width: '17%', fontSize: '2.2cqw' }}>{data.date}</span>
        <span className={field} style={{ left: '53%', top: '37.5%', width: '39%', fontSize: '2.8cqw', fontWeight: 600 }}>{data.receivedFrom}</span>
        <span className={field} style={{ left: '52.5%', top: '49%', width: '40%', fontSize: '2.3cqw' }}>{split > 0 ? words.slice(0, split) : words}</span>
        <span className={field} style={{ left: '30.5%', top: '59.5%', width: '29%', fontSize: '2.3cqw' }}>{split > 0 ? words.slice(split + 1) : ''}</span>
        <span className={field} style={{ left: '67%', top: '58.5%', width: '23%', fontSize: '2.8cqw', fontWeight: 600 }}>{peso(data.amount)}</span>
        <span className={field} style={{ left: '52.5%', top: '70%', width: '40%', fontSize: '2.3cqw' }}>{data.paymentFor}</span>
        <span className={field} style={{ left: '30.5%', top: '80%', width: '43%', fontSize: '2.1cqw' }}>{data.paymentForLine2 || ''}</span>
      </div>
      <div className="flex items-end justify-between gap-4 px-[1%] pb-2 pt-3 font-serif">
        <div className="text-[clamp(14px,2.4vw,20px)] font-bold">
          Received by: <span className="inline-block w-[min(320px,40vw)] border-b border-black" />
          <span className="block pl-[8.5em] text-[0.6em] italic font-normal">Authorized Signature</span>
        </div>
        <div className="text-[clamp(16px,2.8vw,24px)] font-bold">No. <span className="text-red-600 font-mono">{data.number}</span></div>
      </div>
    </div>
  )
}

/** Floating window with the filled receipt and a Print button. */
export default function OfficialReceiptDialog({ data, onClose }: { data: ReceiptData; onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose }, [onClose])
  useEffect(() => {
    closeRef.current?.focus()
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="receipt-title"
      className="receipt-print-root fixed inset-0 z-[110] flex items-center justify-center bg-black/70 p-2 sm:p-4">
      <div className="flex max-h-[96vh] w-full max-w-4xl flex-col overflow-auto rounded-xl bg-white shadow-xl">
        <div className="receipt-no-print flex items-center justify-between gap-3 border-b border-slate-200 p-4">
          <h2 id="receipt-title" className="text-xl font-semibold text-slate-900">Ecclesiastical Receipt</h2>
          <div className="flex gap-2">
            <button type="button" onClick={() => window.print()}
              className="min-h-12 rounded-lg bg-navy px-5 text-[17px] font-semibold text-white">
              <i className="ti ti-printer mr-2" aria-hidden="true" />Print
            </button>
            <button ref={closeRef} type="button" onClick={onClose}
              className="min-h-12 rounded-lg border-2 border-slate-400 px-5 text-[17px] font-semibold text-slate-800">Close</button>
          </div>
        </div>
        <div className="p-3 sm:p-6"><ReceiptSheet data={data} /></div>
      </div>
    </div>
  )
}
