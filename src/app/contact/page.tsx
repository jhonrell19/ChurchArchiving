import Link from 'next/link'
import Footer from '../components/Footer'
import { publishedContent } from '@/lib/publishedSiteContent'
export const dynamic = 'force-dynamic'

// Iglesia Filipina Independiente de Maragondon (Aglipayan), Plus Code 7PFQ+5G5.
const CHURCH_LAT = 14.2728827, CHURCH_LNG = 120.7388697
const CHURCH_MAP_EMBED = `https://maps.google.com/maps?q=${CHURCH_LAT},${CHURCH_LNG}&z=18&output=embed`
const CHURCH_MAP_LINK = `https://www.google.com/maps/search/?api=1&query=${CHURCH_LAT}%2C${CHURCH_LNG}`

export default async function ContactPage() {
  const {address,hours,email,services}=await publishedContent()
  const sunday=services.filter(s=>s.day==='Sunday')
  return <><main className="parish-workspace office-contact">
    <h1>Contact the parish office</h1>
    <div className="contact-directory">
      <section><h2>Visit the parish</h2><p>{address}</p>
        <a href={CHURCH_MAP_LINK} target="_blank" rel="noreferrer">Get directions in Google Maps ↗</a>
        <h2>Office hours</h2><p>{hours}</p>
        {email && <><h2>Email the office</h2><a href={'mailto:'+email}>{email}</a></>}
      </section>
      <section><h2>Sunday Homily</h2>
        {sunday.length?sunday.map((s,i)=><p key={i}>{s.time} · {s.tag}</p>):<p>Contact the office for current Homily times.</p>}
        <Link href="/#parish-calendar">View parish calendar →</Link>
        <h2>Certificate requests</h2><Link href="/login">Sign in to request a certificate →</Link>
      </section>
    </div>
    {/* The church's exact location on Google Maps (Iglesia Filipina Independiente de Maragondon). */}
    <section className="contact-map" aria-labelledby="church-map-title">
      <h2 id="church-map-title">Find the church</h2>
      <iframe title="Map of Iglesia Filipina Independiente de Maragondon" src={CHURCH_MAP_EMBED}
        loading="lazy" referrerPolicy="no-referrer-when-downgrade" allowFullScreen />
    </section>
  </main><Footer address={address}/></>
}
