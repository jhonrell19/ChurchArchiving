'use client'
import { useEffect, useRef, useState } from 'react'
import TemplateDataFields, {type TemplateRecordData} from './TemplateDataFields'

type Limits = {files:number; bytes:number; daily:number; extensions:string[]}
type Row = {file:File; type:string; detected:boolean; name:string; fields:TemplateRecordData; reviewed:boolean; progress:number; message:string; saved:boolean; ocr:'waiting'|'reading'|'done'|'failed'; url:string}
const TYPES=['baptismal','confirmation','marriage']
const LABEL:Record<string,string>={baptismal:'Baptismal',confirmation:'Confirmation',marriage:'Marriage'}
export default function BatchArchive({category,onSaved}:{category:string;onSaved:()=>void}) {
  const [limits,setLimits]=useState<Limits|null>(null)
  const [rows,setRows]=useState<Row[]>([])
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const [batch,setBatch]=useState('')
  const batchRef=useRef('')
  useEffect(()=>{
    fetch('/api/backend/api/archive/batch-limits',{cache:'no-store'}).then(async r=>{
      if(!r.ok) throw Error()
      setLimits(await r.json())
    }).catch(()=>setNotice('Batch limits unavailable. Reopen the archive to retry.'))
  },[])
  function patch(index:number, values:Partial<Row>) {
    setRows(previous=>previous.map((row,i)=>i===index?{...row,...values}:row))
  }
  // OCR results are matched by file, so removing a row mid-batch is safe.
  function patchFile(file:File, update:(row:Row)=>Partial<Row>) {
    setRows(previous=>previous.map(row=>row.file===file?{...row,...update(row)}:row))
  }
  function upload(body:FormData,index:number) {
    return new Promise<void>((resolve,reject)=>{
      const xhr=new XMLHttpRequest()
      xhr.open('POST','/api/backend/api/archive/upload')
      xhr.upload.onprogress=e=>{if(e.lengthComputable)patch(index,{progress:Math.round(99*e.loaded/e.total)})}
      xhr.onload=()=>{
        if(xhr.status===201) return resolve()
        let message='Archive returned HTTP '+xhr.status
        try {message=JSON.parse(xhr.responseText).error || message} catch {}
        reject(new Error(message))
      }
      xhr.onerror=()=>reject(new Error('Connection lost. Check the archive before retrying.'))
      xhr.send(body)
    })
  }
  // Each scan is read with the same OCR (and AI, when enabled) as a single
  // upload, one at a time. Suggestions only fill empty fields and every scan
  // still needs Staff review before it can be saved.
  async function readScans(files:File[], batchId:string) {
    for (const file of files) {
      if (batchRef.current!==batchId) return
      patchFile(file,()=>({ocr:'reading',message:'Reading scan…'}))
      const body=new FormData()
      body.set('file',file)
      body.set('sacrament_type',category)
      try {
        const response=await fetch('/api/backend/api/archive/ocr-preview',{method:'POST',body})
        const data=await response.json().catch(()=>({}))
        if (batchRef.current!==batchId) return
        if (!response.ok) { patchFile(file,()=>({ocr:'failed',message:(data.error||'OCR could not read this scan')+'. Enter the details by hand.'})); continue }
        const archive=(data.archiveFields||{}) as Record<string,string>
        // The server reads the certificate type from the scan itself.
        const type=TYPES.includes(data.sacramentType)?data.sacramentType as string:category
        const moved=type!==category
        patchFile(file,row=>({ocr:'done',reviewed:false,type,detected:moved,
          message:(moved?'Detected as '+LABEL[type]+' (not '+LABEL[category]+'). ':'')+'Filled by OCR. Check against the scan.',
          name:row.name||archive.person_name||'', fields:{...(data.recordData||{}),...Object.fromEntries(Object.entries(row.fields).filter(([,v])=>!!v))} as TemplateRecordData}))
      } catch {
        if (batchRef.current!==batchId) return
        patchFile(file,()=>({ocr:'failed',message:'OCR service unavailable. Enter the details by hand.'}))
      }
    }
  }
  async function submit() {
    if(!limits || busy) return
    setBusy(true)
    let saved=rows.filter(row=>row.saved).length
    try {
      for(const [index,row] of rows.entries()) {
        if(row.saved) continue
        const extension='.'+row.file.name.split('.').pop()?.toLowerCase()
        if(!limits.extensions.includes(extension) || !row.file.size || row.file.size>limits.bytes || !row.name.trim() || !row.reviewed) {
          patch(index,{message:'Check file type, size, name and review confirmation.'});continue
        }
        const body=new FormData()
        for(const [key,value] of Object.entries({batch_id:batch,person_name:row.name.trim(),sacrament_type:row.type,record_data:JSON.stringify(row.fields),review_confirmed:'true',document_type:'Scanned Certificate'})) body.set(key,value)
        body.set('file',row.file)
        try {await upload(body,index);saved++;patch(index,{progress:100,message:'Saved',saved:true})}
        catch(error){patch(index,{message:error instanceof Error?error.message:'Upload failed'})}
      }
      setNotice(saved+' of '+rows.length+' saved.')
      if(saved) onSaved()
    } finally {setBusy(false)}
  }
  return <details className="role-card my-3"><summary>Upload a batch of scans</summary>
    <p>Each scan's certificate type is detected from its text. Check the type on every row before saving.</p>
    {limits && <p>Up to {limits.files} files per batch, {limits.bytes/1048576} MB each. Daily batch allowance: {limits.daily} files. Each scan is read automatically; check every field against its scan before saving.</p>}
    <fieldset disabled={busy || !limits}><label>Select scans<input multiple type="file" accept={limits?.extensions.join(',')} onChange={e=>{
      const files=Array.from(e.target.files||[])
      if(!limits || !files.length) return
      if(files.length>limits.files){setNotice('Choose at most '+limits.files+' files.');return}
      const id=crypto.randomUUID();batchRef.current=id
      setBatch(id);setNotice('');setRows(files.map(file=>({file,type:category,detected:false,name:'',fields:{},reviewed:false,progress:0,message:'Waiting for OCR',saved:false,ocr:'waiting' as const,url:URL.createObjectURL(file)})))
      void readScans(files,id)
    }}/></label>
    {rows.map((row,i)=><details className="role-card my-2" key={batch+'-'+i}><summary>{row.file.name} · {row.message || 'Awaiting review'} <progress max={100} value={row.progress}/></summary>
      <fieldset disabled={row.saved}><label>Name on record<input value={row.name} onChange={e=>patch(i,{name:e.target.value,reviewed:false})}/></label>
      <label>Certificate type<select value={row.type} onChange={e=>patch(i,{type:e.target.value,fields:{},detected:false,reviewed:false})}>
        {TYPES.map(t=><option key={t} value={t}>{LABEL[t]}</option>)}</select></label>
      {row.detected && <p role="alert">This scan reads as a {LABEL[row.type]} certificate, so it will be saved there.</p>}
      {TYPES.includes(row.type) && <TemplateDataFields key={row.type} sacramentType={row.type} value={row.fields} onChange={fields=>patch(i,{fields,reviewed:false})}/>}
      <a href={row.url} target="_blank" rel="noreferrer">Open the scan</a>
      <label><input type="checkbox" checked={row.reviewed} disabled={row.ocr==='reading'||row.ocr==='waiting'} onChange={e=>patch(i,{reviewed:e.target.checked})}/> I reviewed this scan and its fields.</label>
      <button type="button" onClick={()=>setRows(all=>all.filter((_,idx)=>idx!==i))}>Remove file</button></fieldset>
    </details>)}</fieldset>
    <button type="button" disabled={busy||!rows.some(row=>!row.saved)||rows.some(row=>row.ocr==='reading')} onClick={()=>void submit()} className="portal-primary-btn">{busy?'Uploading…':'Save reviewed scans'}</button>
    <p role="status">{notice}</p>
  </details>
}
