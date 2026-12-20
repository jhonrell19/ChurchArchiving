'use client'

import { useEffect, useState } from 'react'
type Notice = {id:number;title:string;body:string;date?:string|null;starts?:string|null;ends?:string|null;category?:string|null;media?:{id:string;type:'image'|'video';url:string}[]}
function prettyDate(value?:string|null){
  if(!value||!/^\d{4}-\d{2}-\d{2}/.test(value))return value||''
  const [y,m,d]=value.slice(0,10).split('-').map(Number)
  return new Date(Date.UTC(y,m-1,d)).toLocaleDateString('en-PH',{month:'long',day:'numeric',year:'numeric',timeZone:'UTC'})
}
// One tidy card per announcement: picture, date, title and a short preview; the full text opens on request.
function NoticeCard({notice}:{notice:Notice}){
  const [open,setOpen]=useState(false)
  const body=(notice.body||'').replace(/\n{3,}/g,'\n\n').trim()
  const long=body.length>120||body.split('\n').length>2
  // Pictures and videos play in the slideshow above, so the list stays text-only.
  return <article className="portal-notice-card">
    <div className="portal-notice-text">
      <p className="portal-notice-meta">
        {notice.date && <span>{prettyDate(notice.date)}</span>}
        {notice.category && <span className="portal-notice-tag">{notice.category}</span>}
      </p>
      <h3>{notice.title}</h3>
      {body && <p id={'notice-body-'+notice.id} className={open||!long?'portal-notice-body':'portal-notice-body portal-notice-clamp'}>{body}</p>}
      {long && <button type="button" className="portal-notice-more" aria-expanded={open} aria-controls={'notice-body-'+notice.id}
        onClick={()=>setOpen(value=>!value)}>{open?'Show less':'Read more'}</button>}
    </div>
  </article>
}

export default function ParishNoticesPreview() {
  const [items,setItems]=useState<Notice[]>([])
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState(false)
  const [now,setNow]=useState('')
  const [showAll,setShowAll]=useState(false)
  useEffect(()=>{
    const update=()=>setNow(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()))
    update();const t=window.setInterval(update,60000);return ()=>window.clearInterval(t)
  },[])
  useEffect(()=>{
    const controller=new AbortController()
    fetch('/api/public-notices',{cache:'no-store',signal:controller.signal})
      .then(async response=>{if(!response.ok)throw Error();return response.json()})
      .then(data=>{if(!controller.signal.aborted)setItems(Array.isArray(data.notices)?data.notices:[])})
      .catch(()=>{if(!controller.signal.aborted)setError(true)})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false)})
    return ()=>controller.abort()
  },[])
  // Only announcements that are posted for today; newest first (the API already sorts them).
  const current=items.filter(n=>!now||((!n.starts||n.starts<=now)&&(!n.ends||n.ends>=now)))
  return <section id="parish-notices" className="portal-notices" aria-labelledby="portal-notices-heading">
    <div className="portal-section-heading">
      <div><p className="portal-eyebrow">Stay informed</p><h2 id="portal-notices-heading">Parish announcements</h2></div>
      <a href="#parish-calendar" className="portal-secondary-btn">View parish calendar</a>
    </div>
    {loading?<p role="status">Loading parish announcements…</p>
      :error?<p>Announcements could not be loaded. Check the calendar or contact the parish office.</p>
      :current.length?<div className="portal-notice-list">
        {(showAll?current:current.slice(0,3)).map(notice=><NoticeCard key={notice.id} notice={notice}/>)}
        {current.length>3 && <button type="button" className="portal-notice-more" aria-expanded={showAll}
          onClick={()=>setShowAll(value=>!value)}>{showAll?'Show fewer announcements':'Show all '+current.length+' announcements'}</button>}
      </div>:<p>No public announcements have been posted yet. Check the calendar for Homily schedules and events.</p>}
  </section>
}
