'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Check } from 'lucide-react'
import toast from 'react-hot-toast'
import { useT } from '@/lib/i18n'

/**
 * Compact copy-to-clipboard affordance for IDs, tokens, and URLs. Shows a
 * momentary check on success and a toast, and is always labelled for screen
 * readers. Icon-only by default; pass `label` to also render the text.
 */
export function CopyButton({
  value,
  what = 'Value',
  label,
  className = '',
}: {
  value: string
  /** Human name used in the aria-label + toast, e.g. "DID". */
  what?: string
  /** Optional visible text rendered before the icon. */
  label?: string
  className?: string
}) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      // No permission, or a page not served over HTTPS: say so instead of a false "copied".
      toast.error(t('copy.failed'))
      return
    }
    setCopied(true)
    toast.success(t('copy.done', { what }))
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 1200)
  }, [value, what, t])

  return (
    <button
      type="button"
      onClick={copy}
      aria-label={t('copy.action', { what })}
      title={t('copy.action', { what })}
      className={`inline-flex items-center gap-1 text-[var(--text-faint)] hover:text-[var(--text)] transition-colors ${className}`}
    >
      {label && <span>{label}</span>}
      {copied ? (
        <Check className="w-3 h-3 text-[color:var(--success)]" />
      ) : (
        <Copy className="w-3 h-3" />
      )}
    </button>
  )
}
