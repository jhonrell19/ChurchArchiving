import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth'
import { isSupervisor } from '@/lib/portalConfig'
import { readEdition,siteEditingEnabled } from '@/lib/publishedSiteContent'
import Editor from './Editor'
export default async function SiteContentPage(){
  const user=await getCurrentUser()
  if (!user) redirect('/login')
  if (!isSupervisor(user)) redirect('/admin')
  const edition=siteEditingEnabled()?await readEdition().catch(()=>null):null
  return <main className="parish-workspace site-editor"><Link href="/admin?page=settings">← Admin settings</Link>
    <h1>Website content management</h1>
    {edition?<Editor initial={edition.content} initialRevision={edition.revision}/>:<p role="status">Website editing is not available right now. Contact the system administrator.</p>}
  </main>
}
