'use client'
import {useEffect,useMemo,useRef,useState} from 'react'

type Media={id:string;type:'image'|'video';url:string;displaySeconds:number;durationSeconds:number|null}
type Notice={id:number;title:string;body?:string|null;starts:string|null;ends:string|null;media:Media[]}
type Slide={key:string;title:string;body:string;src:string|null;type:'image'|'video'|'text';seconds:number}

const FADE_MS=900

/** Current parish announcements only, rotating on their own with a fade.
 *  variant="card": the homepage panel with a caption and previous/next.
 *  variant="background": fills its parent behind other content (no controls). */
export default function ParishSlideshow({variant='card'}:{variant?:'card'|'background'}){
  const [notices,setNotices]=useState<Notice[]>([])
  const [loaded,setLoaded]=useState(false)
  const [current,setCurrent]=useState(0)
  const [today,setToday]=useState('')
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
      if(!n.media?.length) return [{key:'notice-'+n.id,title:n.title,body,src:null,type:'text' as const,seconds:8}]
      return n.media.slice(0,5).map(m=>({key:'media-'+m.id,title:n.title,body,src:m.url,type:m.type,
        seconds:m.type==='video'?Math.min(30,Math.ceil(m.durationSeconds||30)):Math.max(5,Math.min(30,m.displaySeconds||8))}))
    }),[notices,today])
  const count=slides.length
  const index=count?current%count:0
  const slide=slides[index]
  const advance=()=>setCurrent(v=>(v+1)%Math.max(1,count))
  useEffect(()=>{
    if(count<2||!slide)return
    const timer=window.setTimeout(advance,(slide.seconds+(slide.type==='video'?1:0))*1000)
    return ()=>window.clearTimeout(timer)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[index,count,slide?.seconds,slide?.type])
  useEffect(()=>{void videoRef.current?.play().catch(()=>undefined)},[index])

  const background=variant==='background'
  if(!slide){
    if(background) return <div aria-hidden="true" className="absolute inset-0 bg-navy"/>
    return <section aria-label="Parish announcements" className="portal-slideshow">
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
      {s.type==='text'&&!background&&<div className="portal-slide-text absolute inset-0"><div><strong>{s.title}</strong>{s.body&&<p>{s.body}</p>}</div></div>}
      {s.type==='text'&&background&&<div className="absolute inset-0 bg-navy"/>}
    </div>)}
  </>
  if(background) return <div aria-hidden="true" className="absolute inset-0 overflow-hidden">{layers}</div>
  return <section aria-label="Parish announcements" aria-roledescription="carousel" className="portal-slideshow">
    <div className="portal-slide-photo">
      {layers}
      {slide.type!=='text'&&<div className="portal-slide-caption">
        <span>Parish announcement</span>
        <strong>{slide.title}</strong>
      </div>}
    </div>
    {count>1&&<div className="portal-slide-controls">
      <button type="button" aria-label="Previous announcement" onClick={()=>setCurrent(v=>(v-1+count)%count)}>‹</button>
      <span className="portal-slide-count" aria-live="polite">{index+1} of {count}</span>
      <button type="button" aria-label="Next announcement" onClick={advance}>›</button>
    </div>}
  </section>
}
