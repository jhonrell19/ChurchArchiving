/** Progress for "Transcribe Homily in Website".
 *
 * The upload part is measured exactly (bytes sent). The cloud part cannot
 * report progress, so it is an ESTIMATE from the recording's length; it never
 * reaches 100% until the transcript actually arrives.
 */

export type TranscribeStage = 'uploading' | 'processing' | 'done'

/** Share of the bar used by the upload; the rest is speech recognition + summary. */
export const UPLOAD_SHARE = 35
export const PROCESSING_CAP = 97

/** Expected cloud time in seconds: fixed overhead + per-minute speech + summary. */
export function expectedProcessingSeconds(durationSeconds: number | null, fileBytes: number): number {
  const minutes = durationSeconds && Number.isFinite(durationSeconds) && durationSeconds > 0
    ? durationSeconds / 60
    : fileBytes / (1024 * 1024) // ~1 MB per minute for typical compressed audio
  return Math.min(110, Math.max(15, 8 + minutes * 1.2 + 12))
}

/** Overall percent (0-100) shown on the bar. */
export function overallPercent(stage: TranscribeStage, uploadFraction: number,
  elapsedProcessingSeconds: number, expectedSeconds: number): number {
  if (stage === 'done') return 100
  const upload = Math.max(0, Math.min(1, uploadFraction))
  if (stage === 'uploading') return Math.floor(upload * UPLOAD_SHARE)
  const ratio = Math.max(0, elapsedProcessingSeconds) / Math.max(1, expectedSeconds)
  // Eases toward the cap; slows down if the job takes longer than expected.
  const eased = 1 - Math.exp(-2.3 * ratio)
  return Math.min(PROCESSING_CAP, Math.floor(UPLOAD_SHARE + eased * (PROCESSING_CAP - UPLOAD_SHARE)))
}

export function stageLabel(stage: TranscribeStage, percent: number, elapsedSeconds: number,
  expectedSeconds: number): string {
  if (stage === 'done') return 'Done — transcript ready for review'
  if (stage === 'uploading') return `Uploading recording… ${percent}%`
  const remaining = Math.max(0, Math.round(expectedSeconds - elapsedSeconds))
  return elapsedSeconds <= expectedSeconds
    ? `Transcribing and summarizing… about ${percent}% (estimated, ~${remaining}s left)`
    : `Still working… about ${percent}% (taking longer than usual, please keep this page open)`
}

/** Reads the recording's length in the browser; null if the browser can't tell. */
export function readMediaDuration(file: File, timeoutMs = 4000): Promise<number | null> {
  return new Promise(resolve => {
    if (typeof document === 'undefined') { resolve(null); return }
    const url = URL.createObjectURL(file)
    const media = document.createElement(file.type.startsWith('video') ? 'video' : 'audio')
    let finished = false
    const finish = (value: number | null) => {
      if (finished) return
      finished = true
      URL.revokeObjectURL(url)
      resolve(value && Number.isFinite(value) ? value : null)
    }
    media.preload = 'metadata'
    media.onloadedmetadata = () => finish(media.duration)
    media.onerror = () => finish(null)
    setTimeout(() => finish(null), timeoutMs)
    media.src = url
  })
}
