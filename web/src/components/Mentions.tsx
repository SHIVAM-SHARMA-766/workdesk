import { useQuery } from '@tanstack/react-query'
import { forwardRef, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type TextareaHTMLAttributes } from 'react'
import { get } from '../lib/api'
import { initials } from '../lib/format'
import type { Teammate } from '../lib/types'

// Mentions are stored as [[user:7|Asha Rao]]; people see and type "@Asha Rao".
const TOKEN = /\[\[user:(\d+)\|([^[\]\n]{0,120})\]\]/g

interface Pick { id: number; name: string }

export function decodeMentions(value: string): { text: string; picks: Pick[] } {
  const picks: Pick[] = []
  const text = value.replace(TOKEN, (_, id: string, name: string) => {
    if (!picks.some((p) => p.id === Number(id))) picks.push({ id: Number(id), name })
    return `@${name}`
  })
  return { text, picks }
}

export function encodeMentions(text: string, picks: Pick[]): string {
  // Longest names first, so "@Asha Rao" wins over "@Asha".
  let out = text
  for (const p of [...picks].sort((a, b) => b.name.length - a.name.length)) {
    out = out.split(`@${p.name}`).join(`[[user:${p.id}|${p.name}]]`)
  }
  return out
}

// Everyone who can be mentioned: active people (viewers included: they can read).
export function useMentionable() {
  const q = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Teammate[] }>('/api/agents'), staleTime: 60_000 })
  return (q.data?.items ?? []).filter((p) => (p.status ?? 'active') === 'active')
}

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange'> & {
  value: string // encoded
  onChange: (encoded: string) => void
  mentions?: boolean // offer the @ picker (off for customer replies)
}

// A textarea with an @ picker. The value it takes and gives is encoded.
export const MentionTextarea = forwardRef<HTMLTextAreaElement, Props>(function MentionTextarea({ value, onChange, mentions = true, onKeyDown, className, ...rest }, outer) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(outer, () => ref.current!)
  const people = useMentionable()
  const { text, picks } = useMemo(() => decodeMentions(value), [value])
  const [query, setQuery] = useState<{ q: string; at: number; up: boolean } | null>(null)
  const [active, setActive] = useState(0)
  const hits = query ? people.filter((p) => `${p.name} ${p.email}`.toLowerCase().includes(query.q.toLowerCase())).slice(0, 6) : []

  const change = (next: string, extra: Pick[] = []) => onChange(encodeMentions(next, [...picks, ...extra]))
  const look = (el: HTMLTextAreaElement) => {
    if (!mentions) return setQuery(null)
    const upto = el.value.slice(0, el.selectionStart ?? el.value.length)
    const m = /(^|\s)@([^\s@]{0,30})$/.exec(upto)
    // A box at the foot of the screen opens its list upwards.
    const r = el.getBoundingClientRect()
    const up = window.innerHeight - r.bottom < 260 && r.top > 260
    setQuery(m ? { q: m[2], at: upto.length - m[2].length - 1, up } : null)
    setActive(0)
  }
  const pick = (p: Teammate) => {
    const el = ref.current
    if (!el || !query) return
    const name = p.name || p.email
    const caret = el.selectionStart ?? text.length
    const next = text.slice(0, query.at) + `@${name} ` + text.slice(caret)
    change(next, [{ id: p.id, name }])
    setQuery(null)
    const pos = query.at + name.length + 2
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(pos, pos) })
  }
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (query && hits.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % hits.length); return }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + hits.length) % hits.length); return }
      if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') { e.preventDefault(); pick(hits[active]); return }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setQuery(null); return }
    }
    onKeyDown?.(e)
  }

  return (
    <div className="relative">
      <textarea ref={ref} {...rest} className={className} value={text} onKeyDown={keys}
        onChange={(e) => { change(e.target.value); look(e.target) }} onClick={(e) => look(e.currentTarget)} onBlur={() => setTimeout(() => setQuery(null), 150)}
        aria-autocomplete={mentions ? 'list' : undefined} aria-expanded={!!(query && hits.length)} />
      {query && hits.length > 0 && (
        <ul role="listbox" aria-label="Mention someone" className={`absolute left-3 z-20 w-64 overflow-hidden rounded-lg border border-zinc-200 bg-white py-1 text-sm shadow-lg ${query.up ? 'bottom-full mb-1' : 'mt-1'}`}>
          {hits.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active}>
              <button type="button" className={`flex w-full items-center gap-2 px-3 py-1.5 text-left ${i === active ? 'bg-brand-50' : 'hover:bg-zinc-50'}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-50 text-[10px] font-semibold text-brand-700">{initials(p.name, p.email)}</span>
                <span className="min-w-0 flex-1"><span className="block truncate">{p.name || p.email}</span><span className="block truncate text-[11px] text-zinc-500">{p.email}</span></span>
                {p.away && <span className="text-[10px] text-amber-700">away</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
})

// Text with mentions shown as chips (whitespace kept by the parent).
export function MentionText({ text }: { text: string }) {
  const parts: (string | Pick)[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    parts.push(text.slice(last, m.index), { id: Number(m[1]), name: m[2] })
    last = m.index! + m[0].length
  }
  parts.push(text.slice(last))
  return <>{parts.map((p, i) => typeof p === 'string' ? p : <span key={i} className="rounded bg-brand-50 px-1 font-medium text-brand-700" data-mention={p.id}>@{p.name}</span>)}</>
}
