import {NextRequest,NextResponse} from 'next/server'
import {getCurrentUser} from '@/lib/auth'
import {queueAnnouncementAlerts} from '@/lib/announcementAlerts'
import {isSupervisor} from '@/lib/portalConfig'
import {noticeMutationIsSameOrigin} from '@/lib/noticeStudio'
import {notificationFeatureEnabled} from '@/lib/statusNotifications'

export const runtime='nodejs'
const json=(d:object,status=200)=>NextResponse.json(d,{status,headers:{'Cache-Control':'no-store'}})
export async function POST(req:NextRequest,{params}:{params:Promise<{id:string}>}){
  const actor=await getCurrentUser()
  if(!isSupervisor(actor))return json({message:'Administrator required'},403)
  if(!noticeMutationIsSameOrigin(req))return json({message:'Invalid request origin'},403)
  if(!notificationFeatureEnabled())return json({message:'Configure PARISH_STATUS_NOTIFICATIONS first.'},503)
  const id=Number((await params).id)
  if(!Number.isSafeInteger(id)||id<=0)return json({message:'Invalid notice'},400)
  try{
    const result=await queueAnnouncementAlerts(id,actor!.email)
    if(!result)return json({message:'Only a currently published announcement can notify parishioners.'},409)
    const {queued,eligible}=result
    return json({queued,eligible,alreadyQueued:eligible-queued,
      message:'Alerts are queued, not yet sent. Use the delivery queue to submit approved messages.'})
  }catch{return json({message:'Could not queue announcement alerts. Confirm migration and recipient preferences.'},503)}
}
