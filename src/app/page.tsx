import Footer from './components/Footer'
import ParishCalendar from './components/ParishCalendar'
import ParishSlideshow from './components/ParishSlideshow'
import ParishNoticesPreview from './components/ParishNoticesPreview'
import HomepageAuth from './components/HomepageAuth'
import { publishedContent } from '@/lib/publishedSiteContent'

export const dynamic = 'force-dynamic'
export default async function HomePage() {
  const content = await publishedContent()
  return <>
    <main className="portal-home" id="main-content">
      <div id="parish-access" className="portal-home-intro">
        <p className="portal-eyebrow">Our Lady of the Assumption Parish, Maragondon, Cavite</p>
        <h1>{content.title}</h1>
        <p>{content.introduction}</p>
      </div>
      <div className="portal-home-layout">
        <HomepageAuth />
        <div className="portal-home-information">
          <ParishSlideshow />
          <ParishNoticesPreview />
        </div>
      </div>

      <div id="parish-calendar"><ParishCalendar services={content.services}/></div>
    </main>
    <Footer address={content.address}/>
  </>
}
