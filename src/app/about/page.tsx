import {publishedContent} from '@/lib/publishedSiteContent'
import Footer from '../components/Footer'

const TIMELINE = [
  { year: '1900',  title: 'Iglesia Católica Filipina Founded',       desc: 'Catholic Riego de Dios establishes the Iglesia Católica Filipina in Maragondon — two years before the IFI — after the Archbishop of Manila failed to act on the community\'s demands.' },
  { year: '1902',  title: 'Founding of the IFI',                     desc: 'Msgr. Gregorio Aglipay establishes the Iglesia Filipina Independiente, asserting Filipino autonomy in worship and church governance during the American colonial period.' },
  { year: '1903',  title: 'Affiliation with the IFI',                desc: 'The local Maragondon parish affiliates with the IFI, joining the growing national movement for an independent Filipino church.' },
  { year: '1961',  title: 'Full Communion with Episcopal Church',     desc: 'The IFI enters into full communion with the Episcopal Church and Old Catholic churches, broadening its ecumenical ties worldwide.' },
  { year: 'Today', title: 'Continuing the Mission',                  desc: 'Our parish continues to serve Maragondon — preserving sacred records, celebrating the sacraments, and nurturing a community of faith for future generations.' },
]

const VALUES = [
  { title: 'Faith',     desc: 'Rooted in the teachings of Christ, we proclaim the Gospel and administer the sacraments with reverence.' },
  { title: 'Tradition', desc: 'We honor over a century of Filipino Christian heritage, keeping alive the spirit of our founding fathers.' },
  { title: 'Service',   desc: 'We are called to serve — our neighbors, our community, and all those who seek comfort and belonging.' },
]



// ── Reusable style tokens ──
// Same parish palette as the Services page (globals.css @theme).
// Two colours on public pages: wine and white (text stays near-black for reading).
const C = { wine: 'var(--color-wine)', ink: 'var(--color-ink)', muted: 'var(--color-ink)',
  blush: '#ffffff', line: 'var(--color-line)' }
const S = {
  label:    { fontSize: '0.875rem', letterSpacing: '3px', textTransform: 'uppercase' as const, display: 'block', marginBottom: '12px' },
  h2:       { fontWeight: 600, marginBottom: '16px' },
  body:     { fontSize: '1.125rem', lineHeight: 1.75 },
  gold:     { color: C.wine },
  navy:     { color: C.wine },
  muted:    { color: C.muted },
  dimLabel: { color: C.muted },
  dimGold:  { color: 'rgba(255,255,255,0.8)' },
}

function SectionLabel({ text, dark = false }: { text: string; dark?: boolean }) {
  return <span style={{ ...S.label, ...(dark ? S.dimGold : S.dimLabel) }}>{text}</span>
}

function SectionHeader({ label, title, dark = false }: { label: string; title: string; dark?: boolean }) {
  return (
    <div style={{ textAlign: 'center', marginBottom: '48px' }}>
      <SectionLabel text={label} dark={dark} />
      <h2 style={{ ...S.h2, ...(dark ? S.gold : S.navy) }}>{title}</h2>
      <div className="gold-divider"><span /><span className="diamond" /><span /></div>
    </div>
  )
}

export const dynamic = 'force-dynamic'
export default async function AboutPage() {
  const {story,address}=await publishedContent()
  return (
    <>

      {/* HERO */}
      <section style={{ background: C.wine, padding: '128px 28px 80px', textAlign: 'center', position: 'relative', overflow: 'hidden' }}>
        <div style={{ position: 'relative', zIndex: 10, maxWidth: '560px', margin: '0 auto' }}>
          <SectionLabel text="Who We Are" dark />
          {/* Move <HeaderCross /> anywhere in this header to relocate the cross. */}
          <div className="text-white text-4xl mb-4" aria-hidden="true">✝</div>
          <h1 style={{ color: '#ffffff', marginBottom: '16px' }}>About Our Church</h1>
          <p style={{ ...S.body, fontStyle: 'italic', color: 'rgba(255,255,255,0.9)' }}>A heritage of faith, independence, and service to the Filipino people since 1902.</p>
        </div>
      </section>

      {/* OUR STORY */}
      <section style={{ padding: '80px 28px' }}>
        <div style={{ maxWidth: '900px', margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px,1fr))', gap: '52px', alignItems: 'center' }}>
          <div>
            <SectionLabel text="Our Story" />
            <h2 style={{ ...S.h2, ...S.navy, lineHeight: 1.35 }}>Did you know this parish was two years older than the Iglesia Filipina Independiente?</h2>
            {story.map((p, i) => <p key={i} style={{ ...S.body, color: C.muted, marginBottom: '17px' }}>{p}</p>)}
          </div>
          <img src="/images/CPhoto.jpg" alt="Church" style={{ width: '100%', height: '300px', objectFit: 'cover', borderRadius: '12px', border: `1px solid ${C.line}` }} />
        </div>
      </section>

      {/* TIMELINE */}
      <section style={{ background: C.blush, padding: '80px 28px', borderTop: `1px solid ${C.line}`, borderBottom: `1px solid ${C.line}` }}>
        <div style={{ maxWidth: '640px', margin: '0 auto' }}>
          <SectionHeader label="History" title="Our Timeline" />
          <div style={{ position: 'relative', paddingLeft: '36px' }}>
            <div style={{ position: 'absolute', left: '10px', top: 0, bottom: 0, width: '1px', background: C.line }} />
            {TIMELINE.map(({ year, title, desc }, i) => (
              <div key={i} style={{ position: 'relative', marginBottom: '36px' }}>
                <div style={{ position: 'absolute', left: '-26px', top: '4px', width: '12px', height: '12px', borderRadius: '50%', background: C.wine, border: `2px solid ${C.blush}`, boxShadow: `0 0 0 3px ${C.line}` }} />
                <div style={{ ...S.label, ...S.gold, marginBottom: '4px' }}>{year}</div>
                <div className="font-display" style={{ fontSize: '1.2rem', fontWeight: 600, color: C.ink, marginBottom: '8px' }}>{title}</div>
                <p style={{ ...S.body, ...S.muted }}>{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CORE VALUES */}
      <section style={{ padding: '80px 28px' }}>
        <div style={{ maxWidth: '900px', margin: '0 auto' }}>
          <SectionHeader label="What We Stand For" title="Our Core Values" />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px,1fr))', gap: '24px' }}>
            {VALUES.map(({ title, desc }) => (
              <div key={title} style={{ background: '#fff', border: `1px solid ${C.line}`, borderRadius: '12px', padding: '32px 24px', textAlign: 'center' }}>
                <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: C.wine, color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 18px', fontSize: '22px' }}>✝</div>
                <h3 className="font-display" style={{ fontSize: '1.25rem', fontWeight: 600, color: C.wine, marginBottom: '12px' }}>{title}</h3>
                <p style={{ ...S.body, color: C.muted }}>{desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <Footer address={address}/>
    </>
  )
}