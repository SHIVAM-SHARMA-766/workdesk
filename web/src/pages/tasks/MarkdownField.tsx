import { Bold, Code, Italic, Link2, List, ListChecks, Paperclip } from 'lucide-react'
import { useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react'
import { shortcut } from '../../lib/keys'
import { FormError } from '../../auth/AuthLayout'
import { decodeMentions, encodeMentions, MentionTextarea } from '../../components/Mentions'
import { MarkdownView } from '../../components/MarkdownView'
import { upload } from '../../lib/api'
import type { IssueAttachment } from '../../lib/types'

// Markdown with Write / Preview, a small toolbar, @mentions, and files:
// pasting or dropping a file (when issueId is set) attaches it to the task
// and puts a link (or the image itself) at the cursor.
export function MarkdownField({ value, onChange, issueId, onAttached, placeholder, label, minRows = 6, autoFocus, onKeyDown, id }: {
  value: string
  onChange: (v: string) => void
  issueId?: number
  onAttached?: (a: IssueAttachment) => void
  placeholder?: string
  label: string
  minRows?: number
  autoFocus?: boolean
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void
  id?: string
}) {
  const [tab, setTab] = useState<'write' | 'preview'>('write')
  const [busy, setBusy] = useState(0)
  const [err, setErr] = useState<unknown>(null)
  const ref = useRef<HTMLTextAreaElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  // Edit the visible (decoded) text and keep mentions encoded.
  const edit = (f: (text: string, start: number, end: number) => { text: string; start: number; end: number }) => {
    const el = ref.current
    const { text, picks } = decodeMentions(value)
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? text.length
    const r = f(text, start, end)
    onChange(encodeMentions(r.text, picks))
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(r.start, r.end) })
  }
  const wrap = (before: string, after = before, fallback = 'text') => edit((t, s, e) => {
    const sel = t.slice(s, e) || fallback
    return { text: t.slice(0, s) + before + sel + after + t.slice(e), start: s + before.length, end: s + before.length + sel.length }
  })
  const linePrefix = (prefix: string) => edit((t, s, e) => {
    const ls = t.lastIndexOf('\n', s - 1) + 1
    const block = t.slice(ls, e)
    const next = block.split('\n').map((l) => (l.startsWith(prefix) ? l : prefix + l)).join('\n')
    return { text: t.slice(0, ls) + next + t.slice(e), start: ls, end: ls + next.length }
  })
  const insert = (snippet: string) => edit((t, s, e) => {
    const pad = s > 0 && t[s - 1] !== '\n' ? '\n' : ''
    const ins = pad + snippet + '\n'
    return { text: t.slice(0, s) + ins + t.slice(e), start: s + ins.length, end: s + ins.length }
  })

  const attach = async (files: File[]) => {
    if (!issueId || files.length === 0) return
    setErr(null)
    for (const f of files) {
      setBusy((n) => n + 1)
      try {
        const a = await upload<IssueAttachment>(`/api/issues/${issueId}/attachments`, f)
        const name = a.filename.replace(/[[\]]/g, '')
        insert(a.content_type.startsWith('image/') ? `![${name}](${a.url})` : `[${name}](${a.url}?download=1)`)
        onAttached?.(a)
      } catch (x) {
        setErr(x)
      } finally {
        setBusy((n) => n - 1)
      }
    }
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files]
    if (files.length && issueId) { e.preventDefault(); attach(files) }
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = [...e.dataTransfer.files]
    if (files.length && issueId) { e.preventDefault(); e.stopPropagation(); attach(files) }
  }
  const keys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      if (e.key === 'b') { e.preventDefault(); wrap('**'); return }
      if (e.key === 'i') { e.preventDefault(); wrap('_'); return }
    }
    onKeyDown?.(e)
  }
  const tool = (title: string, Icon: typeof Bold, run: () => void) => (
    <button type="button" className="rounded p-1 text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 disabled:opacity-40" title={title} aria-label={title}
      onMouseDown={(e) => e.preventDefault()} onClick={run} disabled={tab !== 'write'}>
      <Icon size={14} />
    </button>
  )

  return (
    <div className="rounded-lg border border-zinc-300 bg-white focus-within:border-brand-500 focus-within:ring-2 focus-within:ring-brand-500/20" onDrop={onDrop}
      onDragOver={(e) => { if (issueId && e.dataTransfer.types.includes('Files')) e.preventDefault() }}>
      <div className="@container border-b border-zinc-200 px-2 py-1">
      <div className="flex flex-wrap items-center gap-0.5 @sm:gap-1">
        <div role="tablist" aria-label={`${label}: write or preview`} className="mr-0.5 flex @sm:mr-2">
          {(['write', 'preview'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`rounded px-2 py-0.5 text-xs capitalize ${tab === t ? 'bg-zinc-100 font-medium text-zinc-900' : 'text-zinc-500 hover:text-zinc-800'}`}>{t}</button>
          ))}
        </div>
        {tool(`Bold (${shortcut('Ctrl+B')})`, Bold, () => wrap('**'))}
        {tool(`Italic (${shortcut('Ctrl+I')})`, Italic, () => wrap('_'))}
        {tool('Code', Code, () => wrap('`'))}
        {tool('Link', Link2, () => wrap('[', '](https://)', 'link text'))}
        {tool('Bulleted list', List, () => linePrefix('- '))}
        {tool('Checklist', ListChecks, () => linePrefix('- [ ] '))}
        {issueId && (
          <>
            {tool('Attach a file', Paperclip, () => fileRef.current?.click())}
            <input ref={fileRef} type="file" multiple hidden onChange={(e) => { attach([...(e.target.files ?? [])]); e.target.value = '' }} />
          </>
        )}
        <span className={`ml-auto text-[11px] text-zinc-400 ${busy > 0 ? '' : 'hidden @sm:inline'}`}>{busy > 0 ? 'Uploading…' : 'Markdown'}</span>
      </div>
      </div>
      {tab === 'write' ? (
        <MentionTextarea ref={ref} id={id} className="block w-full resize-y rounded-b-lg border-0 bg-transparent px-3 py-2 font-mono text-sm leading-6 outline-none"
          style={{ minHeight: `${minRows * 1.5 + 1}rem` }} value={value} onChange={onChange} onKeyDown={keys} onPaste={onPaste}
          placeholder={placeholder} aria-label={label} autoFocus={autoFocus} />
      ) : (
        <div className="min-h-24 px-3 py-2">
          {value.trim() ? <MarkdownView source={value} /> : <p className="text-sm text-zinc-400">Nothing to preview.</p>}
        </div>
      )}
      {err != null && <div className="px-3 pb-2"><FormError error={err} /></div>}
    </div>
  )
}
