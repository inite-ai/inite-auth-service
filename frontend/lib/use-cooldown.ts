'use client'

import { useCallback, useEffect, useState } from 'react'

/**
 * Seconds left before something may be asked for again (a code, a link).
 * The button that sends it shows the count, so a person who is waiting for
 * mail sees when another try is possible instead of pressing into a refusal.
 */
export function useCooldown(seconds = 30): { left: number; start: () => void } {
  const [until, setUntil] = useState(0)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (until <= Date.now()) return
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [until])

  const start = useCallback(() => {
    setNow(Date.now())
    setUntil(Date.now() + seconds * 1000)
  }, [seconds])

  return { left: Math.max(0, Math.ceil((until - now) / 1000)), start }
}
