'use client'

/**
 * What went wrong with a form, said next to it and left there until the
 * next try. `role="alert"` has a screen reader announce it as it appears;
 * a toast is gone before a longer sentence is read.
 */
export function FormError({ message, className = '' }: { message?: string | null; className?: string }) {
  if (!message) return null
  return (
    <p
      role="alert"
      className={`text-sm text-[color:var(--danger)] bg-[color:var(--danger)]/10 border border-[color:var(--danger)]/30 rounded-md px-3 py-2 ${className}`}
    >
      {message}
    </p>
  )
}
