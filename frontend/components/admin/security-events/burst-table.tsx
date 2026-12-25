'use client'

import type { ReactNode } from 'react'
import { Inbox } from 'lucide-react'

export interface BurstColumn<T> {
  label: string
  /** Numbers are right-aligned and tabular. */
  numeric?: boolean
  cell: (row: T) => ReactNode
}

/** One burst question as a table: a title, what it counts, and its rows, largest first. */
export function BurstTable<T>({
  title,
  hint,
  icon: Icon,
  columns,
  rows,
  rowKey,
  empty,
  actions,
}: {
  title: string
  hint: string
  icon: typeof Inbox
  columns: BurstColumn<T>[]
  rows: T[]
  rowKey: (row: T) => string
  empty: string
  actions?: ReactNode
}) {
  return (
    <div className="bg-[var(--bg-elevated)] border border-[var(--border)] rounded-lg overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-[var(--border)]">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[var(--text)]">
            <Icon className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span className="text-xs font-medium">{title}</span>
            <span className="text-[11px] text-[var(--text-muted)]">{rows.length} rows</span>
          </div>
          <p className="mt-0.5 text-[11px] text-[var(--text-faint)]">{hint}</p>
        </div>
        {actions}
      </div>
      {rows.length === 0 ? (
        <div className="px-4 py-6 text-center text-xs text-[var(--text-muted)]">{empty}</div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] text-left text-[11px] font-medium uppercase tracking-wide text-[var(--text-faint)]">
                {columns.map((column) => (
                  <th
                    key={column.label}
                    className={`px-3 py-2 font-medium ${column.numeric ? 'text-right' : ''}`}
                  >
                    {column.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={rowKey(row)}
                  className="border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--bg-overlay)]/60 transition-colors"
                >
                  {columns.map((column) => (
                    <td
                      key={column.label}
                      className={`px-3 py-2 text-[11px] align-top ${
                        column.numeric
                          ? 'text-right tabular-nums text-[var(--text)]'
                          : 'text-[var(--text-muted)]'
                      }`}
                    >
                      {column.cell(row)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

/** An id, a hash or a network in a cell: mono, shortened by the caller, whole in the title. */
export function Mono({ value, shown }: { value: string; shown?: string }) {
  return (
    <span className="font-mono text-[var(--text)]" title={value}>
      {shown ?? value}
    </span>
  )
}
