import Footer from '../components/Footer'
import ParishSlideshow from '../components/ParishSlideshow'
import parishFees from '../../../config/parish_fees.json'

import {publishedContent} from '@/lib/publishedSiteContent'
export const dynamic = 'force-dynamic'

export default async function ServicesPage() {
  const {services,sacraments,ministries,address}=await publishedContent()
  return (
    <>

      {/* Hero: same wine banner as the About page. */}
      <section className="relative bg-wine pt-32 pb-20 px-7 text-center overflow-hidden">
        <div className="relative z-10 max-w-xl mx-auto animate-fade-down">
          <span className="block font-body text-sm tracking-[3px] uppercase text-white/80 mb-4">What We Offer</span>
          <div className="text-white text-4xl mb-4" aria-hidden="true">✝</div>
          <h1 className="font-display font-semibold text-white mb-4" style={{ fontSize: 'clamp(26px,4vw,40px)' }}>Our Services</h1>
          <p className="font-body italic text-white/90 text-lg leading-relaxed">
            Sacraments, worship, and ministries rooted in over a century of faithful service.
          </p>
        </div>
      </section>

      {/* Weekly schedule: announcements rotate behind a wine overlay; times sit on a white card. */}
      <section className="relative overflow-hidden py-20 px-5 sm:px-7">
        <ParishSlideshow variant="background" />
        <div aria-hidden="true" className="absolute inset-0 bg-wine-dark/80" />
        <div className="relative z-10 max-w-2xl mx-auto">
          <div className="rounded-2xl bg-white p-6 sm:p-8 text-center shadow-xl">
            <p className="font-body text-txt-md text-base mb-1">When we gather</p>
            <h2 className="font-display font-semibold text-wine mb-6">Weekly Schedule</h2>
            {!services.length && <p className="text-ink">Contact the parish office for current Mass times.</p>}
            {services.length > 0 && <div className="rounded-xl border border-line overflow-hidden">
              <table className="w-full text-center text-ink">
                <caption className="sr-only">Weekly parish services</caption>
                <thead className="bg-blush text-wine"><tr>{['Day', 'Time', 'Service'].map(label => <th key={label} scope="col" className="px-3 py-3 font-semibold">{label}</th>)}</tr></thead>
                <tbody>{services.map(({ day, time, tag }, i) => <tr key={i} className="border-t border-line">
                  <th scope="row" className="px-3 py-3 font-semibold">{day}</th>
                  <td className="px-3 py-3 whitespace-nowrap">{time}</td>
                  <td className="px-3 py-3">{tag}</td>
                </tr>)}</tbody>
              </table>
            </div>}
          </div>
        </div>
      </section>

      {/* Sacraments */}
      <section className="bg-cream py-20 px-7">
        <div className="max-w-5xl mx-auto">
          <div className="text-center mb-12">
            <p className="font-body text-txt-md text-base mb-1">The sacraments</p>
            <h2 className="font-display font-semibold text-wine text-2xl mb-4">Sacred Rites of the Church</h2>
            <div className="gold-divider"><span /><span className="diamond" /><span /></div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {sacraments.map(({ title, desc }) => (
              <div key={title} className="bg-white border border-line rounded-xl p-8 text-center">
                <h3 className="font-display font-semibold text-wine text-lg mb-3">{title}</h3>
                <p className="font-body text-base text-txt-md leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Published rates; this is informational, not an online checkout. */}
      <section className="bg-blush px-7 py-16 border-y border-line">
        <div className="mx-auto max-w-4xl">
          <h2 className="text-center font-display text-wine text-2xl font-semibold mb-3">Parish Fee Schedule</h2>
          <p className="text-center text-base text-txt-md mb-6">Service fees and certificate copy fees are different charges. Confirm arrangements with parish staff before paying.</p>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 text-base text-ink">
            {[
              ['Baptism service', parishFees.sacramentalServices.baptism],
              ['Matrimony service', parishFees.sacramentalServices.matrimony],
              ['Baptismal certificate copy', parishFees.certificateCopies.baptismal],
              ['Confirmation certificate copy', parishFees.certificateCopies.confirmation],
            ].map(([label, amount]) => (
              <div key={String(label)} className="flex justify-between gap-2 rounded-lg bg-white border border-line p-4">
                <span>{label}</span><strong className="text-wine">₱{Number(amount).toLocaleString('en-PH')}</strong>
              </div>
            ))}
          </div>
          <p className="mt-4 text-sm text-txt-md">These prices do not authorize a payment on their own. Marriage certificate copies require separate parish confirmation.</p>
        </div>
      </section>

      {/* Ministries */}
      <section className="bg-wine py-20 px-7">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-12">
            <span className="block font-body text-sm tracking-[3px] uppercase text-white/80 mb-2">Get Involved</span>
            <h2 className="font-display font-semibold text-white text-2xl mb-4">Parish Ministries</h2>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {ministries.map(({ title:name, desc }) => (
              <div key={name} className="rounded-xl bg-white/10 border border-white/25 p-6">
                <h3 className="font-display text-white text-lg mb-2">{name}</h3>
                <p className="font-body text-white/90 text-base leading-relaxed">{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <Footer address={address}/>
    </>
  )
}