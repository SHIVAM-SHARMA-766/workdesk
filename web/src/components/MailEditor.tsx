import { useQuery } from '@tanstack/react-query'
import { Bold, BookOpen, ChevronLeft, ChevronRight, Code, Folder, Eye, Italic, Link2, List, ListOrdered, MessageSquareText, PenLine, Quote, Search, X } from 'lucide-react'
import { forwardRef, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { shortcut } from '../lib/keys'
import { get, post } from '../lib/api'
import type { KBPageDetail, ReplyTemplate } from '../lib/types'
import { MailFrame } from '../pages/tickets/Conversation'
import { Popover } from '../pages/tickets/shared'

// The editor for email an agent writes (reply, forward, new ticket). The text
// is Markdown, but nobody has to know it: the toolbar and the usual keys
// (Ctrl+B, Ctrl+I, Ctrl+K) add the formatting, lists continue on Enter, and
// Preview shows the email exactly as the customer gets it, signature included
// (rendered by the server that sends it).

interface Article { id: number; title: string; space: string; snippet: string; updated_at: string; url?: string }

type Props = {
  value: string
  onChange: (v: string) => void
  mailboxId?: number
  placeholder?: string
  ariaLabel: string
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  onPasteFiles?: (files: File[]) => void
  // Insert menu: reply templates (filled for this ticket) and knowledge
  // articles, with articles matching `suggestFor` (the ticket subject) first.
  fillTemplate?: (body: string) => string
  suggestFor?: string
  minRows?: string // min-height class
}

export const MailEditor = forwardRef<HTMLTextAreaElement, Props>(function MailEditor(
  { value, onChange, mailboxId, placeholder, ariaLabel, onKeyDown, onPasteFiles, fillTemplate, suggestFor, minRows = 'min-h-36' }, outer) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(outer, () => ref.current!)
  const [preview, setPreview] = useState(false)
  const [linking, setLinking] = useState<{ start: number; end: number; text: string } | null>(null)
  const [url, setUrl] = useState('')

  // The caret goes where an edit left it as soon as React has the new text,
  // before the next key is handled (a frame later, fast typing lands wrong).
  const caret = useRef<[number, number] | null>(null)
  useLayoutEffect(() => {
    const el = ref.current, c = caret.current
    if (!el || !c) return
    caret.current = null
    el.focus(); el.setSelectionRange(c[0], c[1])
  }, [value])
  // Grow with the text (to 60% of the screen), so nothing scrolls out of sight.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || preview) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight + 2, Math.round(window.innerHeight * 0.6))}px`
  }, [value, preview])
  const edit = (next: string, a: number, b = a) => { caret.current = [a, b]; onChange(next) }
  // Replace [start, end) with `text` and select [selA, selB) relative to start.
  const splice = (start: number, end: number, text: string, selA: number, selB: number) =>
    edit(value.slice(0, start) + text + value.slice(end), start + selA, start + selB)
  const sel = () => { const el = ref.current!; return { s: el.selectionStart, e: el.selectionEnd, t: value.slice(el.selectionStart, el.selectionEnd) } }

  const wrap = (mark: string, hint: string) => {
    const { s, e, t } = sel()
    // Already wrapped: unwrap.
    if (t && value.slice(s - mark.length, s) === mark && value.slice(e, e + mark.length) === mark) {
      edit(value.slice(0, s - mark.length) + t + value.slice(e + mark.length), s - mark.length, e - mark.length)
      return
    }
    const inner = t || hint
    splice(s, e, mark + inner + mark, mark.length, mark.length + inner.length)
  }
  const lines = (kind: 'bullet' | 'number' | 'quote') => {
    const { s, e } = sel()
    const from = value.lastIndexOf('\n', s - 1) + 1
    const toNl = value.indexOf('\n', e)
    const to = toNl === -1 ? value.length : toNl
    const block = value.slice(from, to).split('\n')
    const re = kind === 'bullet' ? /^- / : kind === 'number' ? /^\d+\. / : /^> ?/
    const all = block.every((l) => re.test(l))
    const next = block.map((l, i) => all ? l.replace(re, '') : (kind === 'bullet' ? '- ' : kind === 'number' ? `${i + 1}. ` : '> ') + l.replace(/^(- |\d+\. |> ?)/, '')).join('\n')
    splice(from, to, next, next.length, next.length)
  }
  const startLink = () => {
    const { s, e, t } = sel()
    if (/^https?:\/\/\S+$/.test(t.trim())) { splice(s, e, `[](${t.trim()})`, 1, 1); return }
    setLinking({ start: s, end: e, text: t }); setUrl('')
  }
  const addLink = () => {
    if (!linking) return
    let u = url.trim()
    if (!u) { setLinking(null); return }
    if (!/^(https?:|mailto:)/i.test(u)) u = u.includes('@') && !u.includes('/') ? `mailto:${u}` : `https://${u}`
    const label = linking.text || u.replace(/^mailto:/, '')
    const md = `[${label}](${u})`
    setLinking(null)
    splice(linking.start, linking.end, md, md.length, md.length)
  }

  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.ctrlKey || e.metaKey
    if (mod && !e.shiftKey && !e.altKey) {
      const k = e.key.toLowerCase()
      if (k === 'b' || k === 'i' || k === 'k') {
        e.preventDefault(); e.stopPropagation()
        if (k === 'b') wrap('**', 'bold text'); else if (k === 'i') wrap('*', 'text'); else startLink()
        return
      }
    }
    // Lists continue on Enter; Enter on an empty item ends the list.
    if (e.key === 'Enter' && !mod && !e.shiftKey && !e.altKey) {
      const el = e.currentTarget
      if (el.selectionStart === el.selectionEnd) {
        const at = el.selectionStart
        const from = value.lastIndexOf('\n', at - 1) + 1
        const line = value.slice(from, at)
        const m = /^(\s*)(- |\* |(\d+)\. |> )(.*)$/.exec(line)
        if (m) {
          e.preventDefault()
          if (!m[4].trim()) { splice(from, at, '', 0, 0); return }
          const marker = m[3] ? `${Number(m[3]) + 1}. ` : m[2]
          const ins = `\n${m[1]}${marker}`
          splice(at, at, ins, ins.length, ins.length)
          return
        }
      }
    }
    onKeyDown?.(e)
  }
  const paste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files)
    if (files.length && onPasteFiles) { e.preventDefault(); onPasteFiles(files); return }
    // A link pasted over selected words links them.
    const text = e.clipboardData.getData('text/plain').trim()
    const { s, e: end, t } = sel()
    if (t && !t.includes('\n') && /^https?:\/\/\S+$/.test(text)) {
      e.preventDefault()
      const md = `[${t}](${text})`
      splice(s, end, md, md.length, md.length)
    }
  }
  const insert = (text: string) => {
    const el = ref.current
    const at = el ? el.selectionEnd : value.length
    const before = value.slice(0, at)
    const lead = before && !before.endsWith('\n\n') ? (before.endsWith('\n') ? '\n' : '\n\n') : ''
    const ins = lead + text.trim() + '\n'
    setPreview(false)
    edit(before + ins + value.slice(at), at + ins.length)
  }

  const tool = 'rounded p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40'
  const Btn = ({ label, keys: k, onClick, children, wide }: { label: string; keys?: string; onClick: () => void; children: ReactNode; wide?: boolean }) => (
    <button type="button" className={`${tool} ${wide ? 'hidden sm:block' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={onClick} disabled={preview} aria-label={label} title={k ? `${label} (${shortcut(k)})` : label}>{children}</button>
  )
  return (
    <div>
      <div className="flex items-center gap-0.5 border-b border-zinc-100 px-2 py-1" role="toolbar" aria-label="Formatting">
        <Btn label="Bold" keys="Ctrl+B" onClick={() => wrap('**', 'bold text')}><Bold size={15} /></Btn>
        <Btn label="Italic" keys="Ctrl+I" onClick={() => wrap('*', 'text')}><Italic size={15} /></Btn>
        <Btn label="Link" keys="Ctrl+K" onClick={startLink}><Link2 size={15} /></Btn>
        <span className="mx-1 h-4 w-px bg-zinc-200" />
        <Btn label="Bulleted list" onClick={() => lines('bullet')}><List size={15} /></Btn>
        <Btn label="Numbered list" onClick={() => lines('number')}><ListOrdered size={15} /></Btn>
        <Btn label="Quote" wide onClick={() => lines('quote')}><Quote size={15} /></Btn>
        <Btn label="Code" wide onClick={() => wrap('`', 'code')}><Code size={15} /></Btn>
        {fillTemplate && <><span className="mx-1 h-4 w-px bg-zinc-200" /><InsertMenu fill={fillTemplate} suggestFor={suggestFor} onInsert={insert} /></>}
        <div className="ml-auto flex rounded-md bg-zinc-100 p-0.5 text-xs" role="tablist" aria-label="Write or preview">
          <button type="button" role="tab" aria-label="Write" aria-selected={!preview} className={`flex items-center gap-1 rounded px-2 py-0.5 ${!preview ? 'bg-white font-medium shadow-sm' : 'text-zinc-500'}`} onClick={() => { setPreview(false); requestAnimationFrame(() => ref.current?.focus()) }}><PenLine size={12} /><span className="hidden sm:inline">Write</span></button>
          <button type="button" role="tab" aria-label="Preview" aria-selected={preview} className={`flex items-center gap-1 rounded px-2 py-0.5 ${preview ? 'bg-white font-medium shadow-sm' : 'text-zinc-500'}`} onClick={() => setPreview(true)}><Eye size={12} /><span className="hidden sm:inline">Preview</span></button>
        </div>
      </div>
      {linking && !preview && (
        <div className="flex items-center gap-2 border-b border-zinc-100 bg-zinc-50 px-3 py-1.5 text-sm">
          <Link2 size={14} className="shrink-0 text-zinc-400" />
          <input autoFocus className="input py-1 text-sm" placeholder="Paste or type the address" aria-label="Link address" value={url} onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addLink() } if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setLinking(null); ref.current?.focus() } }} />
          <button type="button" className="btn-primary py-1" onClick={addLink}>Add link</button>
          <button type="button" className="btn-ghost p-1" onClick={() => { setLinking(null); ref.current?.focus() }} aria-label="Cancel link"><X size={14} /></button>
        </div>
      )}
      <textarea ref={ref} aria-label={ariaLabel} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)}
        onKeyDown={keys} onPaste={paste} hidden={preview}
        className={`block ${minRows} max-h-[60vh] w-full resize-none overflow-y-auto border-0 bg-transparent px-4 py-3 text-sm outline-none placeholder:text-zinc-400`} />
      {preview && <Preview body={value} mailboxId={mailboxId} />}
    </div>
  )
})

function Preview({ body, mailboxId }: { body: string; mailboxId?: number }) {
  const q = useQuery({
    queryKey: ['mail-preview', body, mailboxId],
    queryFn: () => post<{ html: string }>('/api/tickets/mail-preview', { body, mailbox_id: mailboxId ?? 0 }),
    staleTime: 60_000,
  })
  return (
    <div className="min-h-36 border-b border-zinc-100 bg-zinc-50/60 p-2" aria-label="Email preview">
      <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-400">As the customer will see it</p>
      {q.isPending && <p className="px-2 py-3 text-sm text-zinc-500">Loading preview…</p>}
      {q.isError && <p className="px-2 py-3 text-sm text-red-600">Could not load the preview.</p>}
      {q.data && <div className="overflow-hidden rounded-lg border border-zinc-200 bg-white"><MailFrame html={q.data.html} /></div>}
    </div>
  )
}

// Templates and knowledge articles, searchable, in one menu.
function InsertMenu({ fill, suggestFor, onInsert }: { fill: (body: string) => string; suggestFor?: string; onInsert: (text: string) => void }) {
  return (
    <Popover width="w-[22rem]" button={(open, toggle) => (
      <button type="button" className={`${'flex items-center gap-1 rounded px-1.5 py-1 text-xs font-medium text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900'} ${open ? 'bg-zinc-100' : ''}`}
        onMouseDown={(e) => e.preventDefault()} onClick={toggle} aria-haspopup="menu" aria-expanded={open} title="Insert a reply template or a knowledge article">
        <MessageSquareText size={14} />Insert
      </button>
    )}>
      {(close) => <InsertPanel fill={fill} suggestFor={suggestFor} onPick={(t) => { close(); onInsert(t) }} />}
    </Popover>
  )
}

function InsertPanel({ fill, suggestFor, onPick }: { fill: (body: string) => string; suggestFor?: string; onPick: (text: string) => void }) {
  const [q, setQ] = useState('')
  const term = useDeferredValue(q.trim())
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  // The folder being browsed; null is the top level. Searching looks in all.
  const [folder, setFolder] = useState<string | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const templates = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const articles = useQuery({
    queryKey: ['kb-articles', term, term ? '' : suggestFor ?? ''],
    queryFn: () => get<{ items: Article[] }>(term ? `/api/kb/articles?q=${encodeURIComponent(term)}` : `/api/kb/articles?suggest=1&q=${encodeURIComponent(suggestFor ?? '')}`),
    retry: false, // no Knowledge base access: the section just stays empty
  })
  const all = templates.data?.items ?? []
  const folders: { name: string; count: number }[] = []
  for (const t of all) if (t.folder) { const f = folders.find((x) => x.name === t.folder); if (f) f.count++; else folders.push({ name: t.folder, count: 1 }) }
  const inFolder = folder !== null && !term
  // Top level with folders: the folders, then templates in none of them.
  const showFolders = !term && folder === null ? folders : []
  const tpl = term
    ? all.filter((t) => `${t.name} ${t.folder} ${t.body}`.toLowerCase().includes(term.toLowerCase())).slice(0, 8)
    : inFolder ? all.filter((t) => t.folder === folder) : all.filter((t) => !t.folder).slice(0, folders.length ? 50 : 8)
  const arts = inFolder ? [] : articles.data?.items ?? []
  const open = (f: string | null) => { setFolder(f); setActive(0); search.current?.focus() }
  const rows: { key: string; run: () => void }[] = [
    ...(inFolder ? [{ key: 'back', run: () => open(null) }] : []),
    ...showFolders.map((f) => ({ key: `f${f.name}`, run: () => open(f.name) })),
    ...tpl.map((t) => ({ key: `t${t.id}`, run: () => onPick(fill(t.body)) })),
    ...arts.map((a) => ({ key: `a${a.id}`, run: async () => {
      setBusy(true)
      try { const d = await get<KBPageDetail>(`/api/kb/pages/${a.id}`); onPick(d.page.body) } finally { setBusy(false) }
    } })),
  ]
  useEffect(() => setActive(0), [term])
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, rows.length - 1)) }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)) }
    if (e.key === 'Enter') { e.preventDefault(); rows[active]?.run() }
    if (e.key === 'ArrowRight' && rows[active]?.key.startsWith('f')) { e.preventDefault(); rows[active].run() }
    if ((e.key === 'Backspace' && !q) || e.key === 'ArrowLeft') { if (inFolder) { e.preventDefault(); open(null) } }
  }
  const lead = (inFolder ? 1 : 0) + showFolders.length
  const item = (i: number) => `flex w-full items-start gap-2 rounded px-2 py-1.5 text-left ${i === active ? 'bg-brand-50' : 'hover:bg-zinc-50'}`
  return (
    <div className="text-sm" role="menu" aria-label="Insert">
      <div className="relative mb-1">
        <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input ref={search} autoFocus className="input py-1.5 pl-8 text-sm" placeholder="Search templates and articles" aria-label="Search templates and articles" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={keys} />
      </div>
      <div className="max-h-80 overflow-y-auto">
        <p className="px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Reply templates</p>
        {inFolder && (
          <button type="button" role="menuitem" className={item(0)} onMouseEnter={() => setActive(0)} onClick={() => open(null)} aria-label="Back to all folders">
            <ChevronLeft size={14} className="mt-0.5 shrink-0 text-zinc-400" />
            <span className="flex min-w-0 items-center gap-1.5 font-medium"><Folder size={14} className="shrink-0 text-zinc-400" /><span className="truncate">{folder}</span></span>
          </button>
        )}
        {showFolders.map((f, j) => (
          <button key={f.name} type="button" role="menuitem" className={item(j)} onMouseEnter={() => setActive(j)} onClick={() => open(f.name)} data-folder={f.name}>
            <Folder size={14} className="mt-0.5 shrink-0 text-zinc-400" />
            <span className="min-w-0 flex-1 truncate font-medium">{f.name}</span>
            <span className="text-xs text-zinc-400">{f.count}</span>
            <ChevronRight size={14} className="mt-0.5 shrink-0 text-zinc-300" />
          </button>
        ))}
        {tpl.map((t, k) => {
          const i = lead + k
          return (
            <button key={t.id} type="button" role="menuitem" className={item(i)} onMouseEnter={() => setActive(i)} onClick={() => rows[i].run()}>
              <MessageSquareText size={14} className="mt-0.5 shrink-0 text-zinc-400" />
              <span className="min-w-0"><span className="block truncate font-medium">{t.name}</span><span className="block truncate text-xs text-zinc-500">{term && t.folder ? `${t.folder} · ` : ''}{t.body.replace(/\s+/g, ' ')}</span></span>
            </button>
          )
        })}
        {templates.data && tpl.length === 0 && showFolders.length === 0 && !inFolder && <p className="px-2 py-1 text-xs text-zinc-500">{term ? 'No template matches.' : <>None yet. <Link to="/settings/templates" className="text-brand-600 hover:underline">Add one in Settings</Link>.</>}</p>}
        {!articles.isError && !inFolder && (
          <>
            <p className="px-2 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-zinc-400">{term ? 'Knowledge articles' : 'Articles that may help'}</p>
            {arts.map((a, j) => {
              const i = lead + tpl.length + j
              return (
                <div key={a.id} className="flex items-stretch gap-1" onMouseEnter={() => setActive(i)}>
                <button type="button" role="menuitem" className={`${item(i)} min-w-0 flex-1`} disabled={busy} onClick={() => rows[i].run()} title="Insert the article's text">
                  <BookOpen size={14} className="mt-0.5 shrink-0 text-zinc-400" />
                  <span className="min-w-0"><span className="block truncate font-medium">{a.title}</span><span className="block truncate text-xs text-zinc-500">{a.space}{a.snippet ? ` · ${a.snippet}` : ''}</span></span>
                </button>
                {a.url && <button type="button" role="menuitem" className="flex shrink-0 items-center gap-1 rounded px-2 text-xs font-medium text-brand-600 hover:bg-brand-50" onClick={() => onPick(`[${a.title}](${a.url})`)} title="Insert a link to the public article" aria-label={`Insert link to ${a.title}`}><Link2 size={12} />Link</button>}
                </div>
              )
            })}
            {articles.data && arts.length === 0 && <p className="px-2 py-1 text-xs text-zinc-500">{term ? 'No article matches.' : 'None match this ticket. Search above.'}</p>}
          </>
        )}
      </div>
    </div>
  )
}
