'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { usePathname } from 'next/navigation'

const offices = ['/admin', '/dashboard', '/staff', '/office-reports', '/appointments', '/claims']

export default function ApiWorkspace({ children }: { children: ReactNode }) {
  const path = usePathname()
  return offices.some(root => path === root || path.startsWith(root + '/'))
    ? <Connection>{children}</Connection> : children
}

function Connection({ children }: { children: ReactNode }) {
  // The workspace opens immediately. The parish service is checked quietly in the
  // background (this also wakes it after inactivity); a notice appears only if it
  // is still unreachable after two minutes. No "Connecting" banner on navigation.
  const [offline, setOffline] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let checking = false
    let connected = false
    let hiddenAt = document.hidden ? Date.now() : 0
    let started = Date.now()
    async function check() {
      if (checking || controller.signal.aborted || document.hidden) return
      checking = true
      connected = false
      let delay = 5000
      try {
        const response = await fetch('/api/ready', {
          cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(22000)]),
        })
        if (response.ok && (await response.text()).trim() === 'ready') {
          if (!controller.signal.aborted) { connected = true; setOffline(false) }
          return
        }
        const retry = Number(response.headers.get('retry-after'))
        if (Number.isFinite(retry) && retry > 0) delay = retry * 1000
      } catch {
        // A waking Render instance can time out or return its own loading page.
      } finally { checking = false }
      if (controller.signal.aborted) return
      if (Date.now() + delay - started > 120000) setOffline(true)
      else timer = setTimeout(check, delay)
    }
    function visibility() {
      if (document.hidden) {
        hiddenAt = Date.now()
        clearTimeout(timer)
      } else if (hiddenAt) {
        const longAbsence = Date.now() - hiddenAt >= 15 * 60000
        hiddenAt = 0
        if (longAbsence || !connected) { clearTimeout(timer); started = Date.now(); void check() }
      }
    }
    void check()
    document.addEventListener('visibilitychange', visibility)
    return () => {
      controller.abort()
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [attempt])

  return <>
    {offline && <section role="alert" className="mx-auto w-full max-w-3xl rounded-xl border bg-white p-5">
      <p>The parish service is still unavailable. Some information may not load.</p>
      <button type="button" className="mt-3 rounded-lg border px-4 py-2" onClick={() => { setOffline(false); setAttempt(n => n + 1) }}>Reconnect</button>
    </section>}
    {children}
  </>
}
