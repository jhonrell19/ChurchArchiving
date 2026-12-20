'use client'
import {useEffect,useMemo,useRef,useState} from 'react'

type Media={id:string;type:'image'|'video';url:string;displaySeconds:number;durationSeconds:number|null}
type Notice={id:number;title:string;body?:string|null;date?:string|null;category?:string|null;starts:string|null;ends:string|null;media:Media[]}
type Slide={key:string;title:string;body:string;full:string;date:string;category:string;src:string|null;type:'image'|'video'|'text';seconds:number}

function prettyDate(value?:string|null){
  if(!value||!/^\d{4}-\d{2}-\d{2}/.test(value))return value||''
  const [y,m,d]=value.slice(0,10).split('-').map(Number)
  return new Date(Date.UTC(y,m-1,d)).toLocaleDateString('en-PH',{month:'long',day:'numeric',year:'numeric',timeZone:'UTC'})
}

const FADE_MS=900

/** Current parish announcements only, rotating on their own with a fade.
 *  variant="card": the homepage panel with a caption and previous/next.
 *  variant="background": fills its parent behind other content (no controls). */
export default function ParishSlideshow({variant='card'}:{variant?:'card'|'background'}){
  const [notices,setNotices]=useState<Notice[]>([])
  const [loaded,setLoaded]=useState(false)
  const [current,setCurrent]=useState(0)
  const [today,setToday]=useState('')
  // While someone reads the full text, the slideshow waits.
  const [reading,setReading]=useState(false)
  const videoRef=useRef<HTMLVideoElement|null>(null)
  useEffect(()=>{
    setToday(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()))
    const controller=new AbortController()
    fetch('/api/public-notices',{cache:'no-store',signal:controller.signal})
      .then(r=>r.ok?r.json():{notices:[]})
      .then(data=>{if(!controller.signal.aborted){setNotices(Array.isArray(data.notices)?data.notices:[]);setLoaded(true)}})
      .catch(()=>setLoaded(true))
    return ()=>controller.abort()
  },[])
  const slides=useMemo<Slide[]>(()=>notices
    .filter(n=>!today||((!n.starts||n.starts<=today)&&(!n.ends||n.ends>=today)))
    .flatMap((n):Slide[]=>{
      const body=(n.body||'').replace(/\s+/g,' ').trim().slice(0,220)
      const info={title:n.title,body,full:(n.body||'').replace(/\n{3,}/g,'\n\n').trim(),date:prettyDate(n.date),category:n.category||''}
      if(!n.media?.length) return [{key:'notice-'+n.id,...info,src:null,type:'text' as const,seconds:8}]
      return n.media.slice(0,5).map(m=>({key:'media-'+m.id,...info,src:m.url,type:m.type,
        seconds:m.type==='video'?Math.min(30,Math.ceil(m.durationSeconds||30)):Math.max(5,Math.min(30,m.displaySeconds||8))}))
    }),[notices,today])
  const count=slides.length
  const index=count?current%count:0
  const slide=slides[index]
  const advance=()=>{setReading(false);setCurrent(v=>(v+1)%Math.max(1,count))}
  const back=()=>{setReading(false);setCurrent(v=>(v-1+count)%count)}
  useEffect(()=>{
    if(count<2||!slide||reading)return
    const timer=window.setTimeout(advance,(slide.seconds+(slide.type==='video'?1:0))*1000)
    return ()=>window.clearTimeout(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[index,count,slide?.seconds,slide?.type,reading])
  useEffect(()=>{void videoRef.current?.play().catch(()=>undefined)},[index])

  const background=variant==='background'
  const heading=<div className="portal-section-heading portal-announce-head">
    <div><p className="portal-eyebrow">Stay informed</p><h2 id="portal-notices-heading">Parish announcements</h2></div>
    <a href="#parish-calendar" className="portal-secondary-btn">View parish calendar</a>
  </div>
  if(!slide){
    if(background) return <div aria-hidden="true" className="absolute inset-0 bg-navy"/>
    return <section aria-labelledby="portal-notices-heading" className="portal-slideshow">
      {heading}
      <div className="portal-slide-photo portal-slide-text">
        <div><strong>{loaded?'No current announcements':'Loading announcements…'}</strong>
          {loaded&&<p>Parish notices will appear here when they are posted.</p>}</div>
      </div>
    </section>
  }
  const layers=<>
    {slides.map((s,i)=><div key={s.key} aria-hidden={i!==index}
      className="absolute inset-0 transition-opacity ease-in-out"
      style={{opacity:i===index?1:0,transitionDuration:FADE_MS+'ms'}}>
      {s.type==='image'&&s.src&&<img src={s.src} alt={background?'':s.title} className="absolute inset-0 h-full w-full object-cover" loading={i===0?'eager':'lazy'}/>}
      {s.type==='video'&&s.src&&i===index&&<video ref={videoRef} src={s.src} className="absolute inset-0 h-full w-full object-cover"
        autoPlay muted playsInline preload="metadata" onEnded={advance} aria-label={'Parish announcement: '+s.title}/>}
      {s.type==='text'&&!background&&<div className="portal-slide-text absolute inset-0"><div><strong>{s.title}</strong></div></div>}
      {s.type==='text'&&background&&<div className="absolute inset-0 bg-navy"/>}
    </div>)}
  </>
  if(background) return <div aria-hidden="true" className="absolute inset-0 overflow-hidden">{layers}</div>
  const long=slide.full.length>140||slide.full.split('\n').length>2
  // One panel: the picture or video, then the details of the same announcement, then previous/next.
  return <section aria-labelledby="portal-notices-heading" aria-roledescription="carousel" className="portal-slideshow">
    {heading}
    <div className="portal-slide-photo">{layers}</div>
    <div className="portal-announce-details" aria-live="polite">
      <p className="portal-notice-meta">
        {slide.date&&<span>{slide.date}</span>}
        {slide.category&&<span className="portal-notice-tag">{slide.category}</span>}
      </p>
      <h3>{slide.title}</h3>
      {slide.full&&<p id="portal-announce-body" className={reading||!long?'portal-notice-body':'portal-notice-body portal-notice-clamp'}>{slide.full}</p>}
      {long&&<button type="button" className="portal-notice-more" aria-expanded={reading} aria-controls="portal-announce-body"
        onClick={()=>setReading(value=>!value)}>{reading?'Show less':'Read more'}</button>}
    </div>
    {count>1&&<div className="portal-slide-controls">
      <button type="button" aria-label="Previous announcement" onClick={back}>‹</button>
      <span className="portal-slide-count">{index+1} of {count}</span>
      <button type="button" aria-label="Next announcement" onClick={advance}>›</button>
    </div>}
  </section>
}
