'use client'

type PagerProps = {
  page: number
  pages: number
  /** Total matching items, when the server reports it. */
  total?: number
  pageSize?: number
  disabled?: boolean
  label: string
  /** id of the list to scroll back to after changing page. */
  anchorId?: string
  onPage: (page: number) => void
}

/** Page numbers to show: always the first and last, the current page and its neighbours. */
function pageList(page: number, pages: number): (number | 'gap')[] {
  const wanted = new Set([1, pages, page - 1, page, page + 1].filter(n => n >= 1 && n <= pages))
  if (page <= 3) [2, 3, 4].forEach(n => n <= pages && wanted.add(n))
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach(n => n >= 1 && wanted.add(n))
  const sorted = [...wanted].sort((a, b) => a - b)
  const out: (number | 'gap')[] = []
  sorted.forEach((n, i) => {
    if (i && n - sorted[i - 1] > 1) out.push('gap')
    out.push(n)
  })
  return out
}

/** Website-style pagination shown below a list: a "Showing x–y of z" summary,
 *  Previous/Next and numbered pages. Moving to another page scrolls back to the list. */
export default function Pager({ page, pages, total, pageSize = 20, disabled, label, anchorId, onPage }: PagerProps) {
  const safePages = Math.max(1, pages)
  const go = (target: number) => {
    if (disabled || target < 1 || target > safePages || target === page) return
    onPage(target)
    if (anchorId && typeof document !== 'undefined') {
      document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }
  }
  const first = total ? (page - 1) * pageSize + 1 : 0
  const last = total ? Math.min(page * pageSize, total) : 0
  return (
    <nav className="parish-pagination" aria-label={label}>
      <p className="parish-pagination-summary" aria-live="polite">
        {typeof total === 'number'
          ? (total === 0 ? 'No results' : `Showing ${first}–${last} of ${total}`)
          : `Page ${page} of ${safePages}`}
      </p>
      {safePages > 1 && (
        <div className="parish-pagination-controls">
          <button type="button" onClick={() => go(page - 1)} disabled={disabled || page <= 1} aria-label="Previous page">
            <span aria-hidden="true">‹</span> Previous
          </button>
          {pageList(page, safePages).map((item, index) => item === 'gap'
            ? <span key={'gap' + index} className="parish-pagination-gap" aria-hidden="true">…</span>
            : <button type="button" key={item} onClick={() => go(item)} disabled={disabled}
                aria-label={`Page ${item}`} aria-current={item === page ? 'page' : undefined}
                className={item === page ? 'is-current' : undefined}>{item}</button>)}
          <button type="button" onClick={() => go(page + 1)} disabled={disabled || page >= safePages} aria-label="Next page">
            Next <span aria-hidden="true">›</span>
          </button>
        </div>
      )}
    </nav>
  )
}
