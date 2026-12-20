// Branded HTML layout for every parish email (notices, verification, password reset).
// Email clients ignore <style> blocks and modern CSS, so everything is inline and table-based.

export const PARISH_NAME = 'Iglesia Filipina Independiente – Maragondon'
export const PARISH_ADDRESS = '7PFQ+5G5, Maragondon, Cavite'
export const PARISH_HOURS = 'Monday – Friday, 8:00 AM – 5:00 PM'
const WINE = '#783645'
const INK = '#34292a'
const MUTED = '#605351'

export function escapeHtml(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

export type ParishEmail = {
  baseUrl: string
  /** Short line shown in the inbox list next to the subject. */
  preview?: string
  /** Plain text; escaped here. Leave out for a generic greeting. */
  greetingName?: string | null
  heading: string
  /** Plain-text paragraphs; escaped here. */
  paragraphs: string[]
  /** Label/value rows shown in a details box; escaped here. */
  details?: [string, string][]
  /** Plain-text "what to do next" items; escaped here. */
  steps?: string[]
  button?: { label: string; url: string }
  /** Extra plain-text note under the button, such as a link expiry. */
  note?: string
  /** Why the person received this email. */
  reason: string
}

export function renderParishEmail(mail: ParishEmail) {
  const base = mail.baseUrl.replace(/\/$/, '')
  const p = (text: string) =>
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${INK}">${escapeHtml(text)}</p>`
  const greeting = p(mail.greetingName?.trim() ? `Hello ${mail.greetingName.trim().slice(0, 60)},` : 'Hello,')
  const details = mail.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;border:1px solid #ddd5d8;border-radius:8px;background:#faf7f8">
        ${mail.details.map(([label, value]) => `<tr>
          <td style="padding:10px 14px;font-size:13px;color:${MUTED};width:38%;vertical-align:top;border-bottom:1px solid #eee6e9">${escapeHtml(label)}</td>
          <td style="padding:10px 14px;font-size:14px;color:${INK};font-weight:600;vertical-align:top;border-bottom:1px solid #eee6e9">${escapeHtml(value)}</td>
        </tr>`).join('')}
      </table>`
    : ''
  const steps = mail.steps?.length
    ? `<p style="margin:0 0 8px;font-size:15px;font-weight:700;color:${INK}">What to do next</p>
       <ol style="margin:0 0 20px;padding-left:20px;font-size:15px;line-height:1.6;color:${INK}">
         ${mail.steps.map(step => `<li style="margin-bottom:4px">${escapeHtml(step)}</li>`).join('')}
       </ol>`
    : ''
  const button = mail.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 20px"><tr>
         <td style="border-radius:8px;background:${WINE}">
           <a href="${escapeHtml(mail.button.url)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:700;color:#ffffff;text-decoration:none">${escapeHtml(mail.button.label)}</a>
         </td></tr></table>
       <p style="margin:0 0 16px;font-size:12px;line-height:1.5;color:${MUTED}">If the button does not work, open this link: <a href="${escapeHtml(mail.button.url)}" style="color:${WINE};word-break:break-all">${escapeHtml(mail.button.url)}</a></p>`
    : ''
  const note = mail.note ? p(mail.note) : ''
  return `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#f4f1f2">
<div style="display:none;max-height:0;overflow:hidden">${escapeHtml(mail.preview || mail.heading)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f1f2;padding:24px 12px;font-family:Arial,Helvetica,sans-serif">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden">
    <tr><td align="center" style="padding:28px 24px 16px">
      <img src="${base}/images/ifi-logo.png" width="56" height="73" alt="IFI Maragondon" style="display:block;border:0">
      <p style="margin:10px 0 0;font-size:18px;font-weight:700;color:${WINE}">IFI Maragondon Parish</p>
      <p style="margin:2px 0 0;font-size:12px;color:${MUTED}">Smart Parish System</p>
    </td></tr>
    <tr><td style="height:6px;background:${WINE};font-size:0;line-height:0">&nbsp;</td></tr>
    <tr><td style="padding:28px 32px 12px">
      ${greeting}
      <p style="margin:0 0 16px;font-size:20px;line-height:1.35;font-weight:700;color:${INK}">${escapeHtml(mail.heading)}</p>
      ${mail.paragraphs.map(p).join('')}
      ${details}
      ${steps}
      ${button}
      ${note}
      <p style="margin:8px 0 0;font-size:15px;line-height:1.6;color:${INK}">God bless,<br>The IFI Maragondon Parish Office</p>
    </td></tr>
  </table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px">
    <tr><td align="center" style="padding:20px 24px;font-size:12px;line-height:1.6;color:#8a7d80">
      ${escapeHtml(mail.reason)}<br>
      For your safety, the parish will never ask for your password or one-time codes.<br><br>
      <strong style="color:${MUTED}">${escapeHtml(PARISH_NAME)}</strong><br>
      ${escapeHtml(PARISH_ADDRESS)} · Office hours: ${escapeHtml(PARISH_HOURS)}<br>
      <a href="${base}" style="color:${WINE}">ifimaragondon.org</a>
    </td></tr>
  </table>
</td></tr></table></body></html>`
}
