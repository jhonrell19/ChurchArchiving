'use client'

import { useEffect, useMemo, useState } from 'react'
import { inputCls } from '../data/ui'
import MassMediaPlayer from '../../components/MassMediaPlayer'

type MassRecord = {
  id: number
  title: string
  priest: string
  category: string
  date: string
  duration: string
  status: string
  filename: string | null
  filepath: string | null
  transcriptText: string | null
  summaryText: string | null
  hasTranscript: boolean
}

export default function ArchivesPage() {
  const [playing, setPlaying] = useState<MassRecord | null>(null)
  const [search, setSearch] = useState('')
  const [priest, setPriest] = useState('All Priests')
  const [category, setCategory] = useState('All Categories')
  const [masses, setMasses] = useState<MassRecord[]>([])
  const [loading, setLoading] = useState(true)

  const loadMasses = async () => {
    try {
      setLoading(true)

      const res = await fetch('/api/backend/api/masses')

      if (!res.ok) {
        throw new Error('Failed to load homily recordings')
      }

      const data = await res.json()
      setMasses(data.masses || [])
    } catch (err) {
      console.warn('Homily archive load error:', err)
      setMasses([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    queueMicrotask(() => void loadMasses())
  }, [])

  const priests = useMemo(() => {
    const uniquePriests = Array.from(
      new Set(
        masses
          .map(m => m.priest)
          .filter(Boolean)
      )
    )

    return ['All Priests', ...uniquePriests]
  }, [masses])

  const categories = useMemo(() => {
    const uniqueCategories = Array.from(
      new Set(
        masses
          .map(m => m.category)
          .filter(Boolean)
      )
    )

    return ['All Categories', ...uniqueCategories]
  }, [masses])

  const [term, setTerm] = useState('')
  const [date, setDate] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setTerm(search.trim().toLowerCase()), 250)
    return () => window.clearTimeout(timer)
  }, [search])
  const filtered = masses.filter(m => (!date || m.date === date) &&
    (priest === 'All Priests' || m.priest === priest) &&
    (category === 'All Categories' || m.category === category) &&
    (
      m.title?.toLowerCase().includes(term) ||
      m.priest?.toLowerCase().includes(term) ||
      m.category?.toLowerCase().includes(term)
    )
  )

  return (
    <div>
      {playing?.filepath && <MassMediaPlayer transcript={playing.transcriptText} summary={playing.summaryText} title={playing.title} filepath={playing.filepath} onClose={() => setPlaying(null)} />}
      <h2 className="font-display text-navy-mid text-xl font-semibold mb-1">
        Homily Archives
      </h2>

      <p className="font-body text-[#6b8caa] text-[14px] mb-6">
        Browse and watch all archived homilies and church services uploaded by the parish admin.
      </p>

      {/* Filters apply as soon as they change; there is no Apply button. */}
      <div className="mb-6 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1 text-[14px] font-medium text-navy-mid sm:col-span-2">Search
            <span className="relative">
              <i className="ti ti-search absolute left-3 top-1/2 -translate-y-1/2 text-[#9ab0c4] text-[16px]" aria-hidden="true" />
              <input type="search" placeholder="Title, priest or topic" value={search}
                onChange={e => setSearch(e.target.value)} className={`pl-9 ${inputCls}`} />
            </span>
          </label>
          <label className="flex flex-col gap-1 text-[14px] font-medium text-navy-mid">Priest
            <select value={priest} onChange={e => setPriest(e.target.value)} className={inputCls}>
              {priests.map(p => <option key={p}>{p}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[14px] font-medium text-navy-mid">Recording date
            <input type="date" className={inputCls} value={date} onChange={e => setDate(e.target.value)} />
          </label>
        </div>
        {categories.length > 1 && <div role="group" aria-label="Topic" className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-medium text-navy-mid">Topic</span>
          {categories.map(c => <button key={c} type="button" aria-pressed={category === c} onClick={() => setCategory(c)}
            className={`min-h-10 rounded-full border px-4 text-[14px] ${category === c ? 'border-gold bg-gold text-white' : 'border-gold/25 bg-white text-navy-mid hover:bg-gold/10'}`}>
            {c === 'All Categories' ? 'All topics' : c}
          </button>)}
          {(category !== 'All Categories' || priest !== 'All Priests' || date || search) &&
            <button type="button" className="min-h-10 px-2 text-[14px] underline text-navy-mid"
              onClick={() => { setCategory('All Categories'); setPriest('All Priests'); setDate(''); setSearch('') }}>Clear filters</button>}
        </div>}
        <p className="text-[14px] text-[#6b8caa]" aria-live="polite">{loading ? '' : `${filtered.length} of ${masses.length} recordings`}</p>
      </div>

      {loading ? (
        <div className="bg-white border border-gold/20 rounded-xl p-12 text-center">
          <p className="font-body text-[#9ab0c4] text-[14px]">
            Loading homily recordings...
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-gold/20 rounded-xl p-12 text-center">
          <i className="ti ti-video-off text-gold/30 text-5xl mb-3 block" />
          <p className="font-display text-navy-mid text-[14px] font-semibold mb-1">
            No homily recordings found
          </p>
          <p className="font-body text-[#9ab0c4] text-[13px]">
            Homily recordings will appear here after the admin uploads them.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
          {filtered.map(m => (
            <article
              key={m.id}
              className="flex h-full flex-col bg-white border border-gold/20 rounded-xl overflow-hidden"
            >
              <div className="aspect-video bg-navy flex items-center justify-center relative">
                {m.filepath ? <button type="button" aria-label={`Play ${m.title}`} onClick={() => setPlaying(m)} className="text-gold"><i className="ti ti-player-play text-3xl" /></button> : <i className="ti ti-video-off text-gold text-3xl" />}

                {m.hasTranscript && (
                  <span className="absolute top-3 right-3 font-display text-[10px] tracking-wider bg-gold text-navy px-2 py-1 rounded-full">
                    AI Transcript
                  </span>
                )}

                <span className="absolute bottom-3 right-3 font-body text-[10px] text-gold/70">
                  {m.duration || 'No duration'}
                </span>
              </div>

              <div className="flex flex-1 flex-col gap-2 p-4">
                <h3 className="font-display text-navy-mid font-semibold leading-snug line-clamp-2">
                  {m.title}
                </h3>

                <p className="font-body text-[#6b8caa]">
                  {m.priest || 'No priest assigned'}
                </p>

                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[10px] tracking-wider border border-gold/25 text-gold bg-gold/10 px-2 py-0.5 rounded-full">
                    {m.category?.replace(/\bMass\b/g,'Homily') || 'General'}
                  </span>

                  <span className="font-body text-[11px] text-[#9ab0c4]">
                    {m.date || 'No date'}
                  </span>
                </div>

                <div className="mt-auto flex gap-2 flex-wrap pt-2">
                  {m.filepath ? (
                    <button type="button" onClick={() => setPlaying(m)}
                      className="inline-flex items-center gap-1.5 font-display text-[10px] tracking-wider text-gold border border-gold/30 px-3 py-1.5 rounded-lg bg-gold/5"
                    >
                      <i className="ti ti-player-play text-[13px]" />
                      Watch Recording
                    </button>
                  ) : (
                    <span className="font-body text-[11px] text-[#9ab0c4]">
                      No media file attached
                    </span>
                  )}

                  {m.hasTranscript && (
                    <span className="inline-flex items-center gap-1.5 font-display text-[10px] tracking-wider text-green-700 border border-green-200 px-3 py-1.5 rounded-lg bg-green-50">
                      <i className="ti ti-file-text text-[13px]" />
                      Transcript Available
                    </span>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  )
}