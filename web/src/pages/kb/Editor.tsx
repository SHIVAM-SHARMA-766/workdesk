import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { Bold, Code, Heading2, ImagePlus, Italic, Link2, ListChecks, Network, SquareDashed } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { shortcut } from '../../lib/keys'
import { isImageFile } from '../../lib/images'

const highlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.35em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.2em', fontWeight: '700' },
  { tag: t.heading3, fontWeight: '700' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.link, color: 'var(--color-brand-600)' },
  { tag: t.url, color: '#71717a' },
  { tag: t.monospace, fontFamily: 'ui-monospace, Menlo, monospace', color: '#be185d' },
  { tag: t.quote, color: '#71717a', fontStyle: 'italic' },
  { tag: t.processingInstruction, color: '#a1a1aa' },
])

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '15px', backgroundColor: 'transparent' },
  '.cm-scroller': { fontFamily: 'ui-sans-serif, system-ui, sans-serif', lineHeight: '1.7', padding: '8px 0' },
  '.cm-content': { caretColor: 'currentColor', maxWidth: '48rem', padding: '0 12px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-line': { padding: '0' },
  '.cm-placeholder': { color: '#a1a1aa' },
})

// Wrap the selection (or insert a template) at the cursor.
function wrap(view: EditorView, before: string, after = before, fallback = '') {
  const { from, to } = view.state.selection.main
  const sel = view.state.sliceDoc(from, to) || fallback
  view.dispatch({
    changes: { from, to, insert: before + sel + after },
    selection: { anchor: from + before.length, head: from + before.length + sel.length },
  })
  view.focus()
}

function linePrefix(view: EditorView, prefix: string) {
  const line = view.state.doc.lineAt(view.state.selection.main.from)
  view.dispatch({ changes: { from: line.from, insert: prefix } })
  view.focus()
}

export type ImageUploader = (file: File) => Promise<{ url: string; name: string }>

let uploadSeq = 0

// Inserts a placeholder at `pos`, uploads, then swaps in the real image link.
// The placeholder is found by its text, so typing elsewhere meanwhile is safe.
async function insertImages(view: EditorView, files: File[], pos: number, upload: ImageUploader, onError: (msg: string) => void) {
  const jobs = files.map((f) => ({ f, tag: `![Uploading ${f.name.replace(/[[\]()]/g, '') || 'image'}…](uploading-${++uploadSeq})` }))
  const line = view.state.doc.lineAt(pos)
  const lead = pos > line.from ? '\n' : ''
  const text = lead + jobs.map((j) => j.tag).join('\n') + '\n'
  view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length } })
  view.focus()
  await Promise.all(jobs.map(async ({ f, tag }) => {
    let replacement = ''
    try {
      const r = await upload(f)
      const alt = /^pasted-/.test(r.name) ? 'Pasted image' : r.name.replace(/\.[a-z0-9]+$/i, '').replace(/[[\]]/g, '') || 'image'
      replacement = `![${alt}](${r.url})`
    } catch (e) {
      onError(`${f.name || 'Image'}: ${(e as Error).message}`)
    }
    const at = view.state.doc.toString().indexOf(tag)
    if (at < 0) return
    let to = at + tag.length
    if (!replacement && view.state.sliceDoc(to, to + 1) === '\n') to++
    view.dispatch({ changes: { from: at, to, insert: replacement } })
  }))
}

export default function Editor({ value, onChange, autoFocus, onUpload, onUploadError }: {
  value: string; onChange: (v: string) => void; autoFocus?: boolean
  onUpload?: ImageUploader; onUploadError?: (msg: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const changeRef = useRef(onChange)
  changeRef.current = onChange
  const uploadRef = useRef(onUpload)
  uploadRef.current = onUpload
  const errRef = useRef(onUploadError)
  errRef.current = onUploadError
  const startUpload = (v: EditorView, files: File[], pos: number) => {
    const up = uploadRef.current
    const imgs = files.filter(isImageFile)
    if (!up || imgs.length === 0) return false
    void insertImages(v, imgs, pos, up, (m) => errRef.current?.(m))
    return true
  }

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          markdown(),
          syntaxHighlighting(highlight),
          EditorView.lineWrapping,
          placeholder('Write in Markdown…  [[Page]] links pages, [[ticket:12]] / [[task:WD-3]] mention work'),
          keymap.of([
            { key: 'Mod-b', run: (vw) => { wrap(vw, '**'); return true } },
            { key: 'Mod-i', run: (vw) => { wrap(vw, '_'); return true } },
            { key: 'Mod-k', run: (vw) => { wrap(vw, '[[', ']]', 'Page'); return true } },
            indentWithTab, ...defaultKeymap, ...historyKeymap,
          ]),
          theme,
          EditorView.updateListener.of((u) => { if (u.docChanged) changeRef.current(u.state.doc.toString()) }),
          EditorView.domEventHandlers({
            paste: (e, vw) => {
              const files = Array.from(e.clipboardData?.files ?? [])
              if (!files.some(isImageFile)) return false
              e.preventDefault()
              return startUpload(vw, files, vw.state.selection.main.from)
            },
            dragover: (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); return true } return false },
            drop: (e, vw) => {
              const files = Array.from(e.dataTransfer?.files ?? [])
              if (!files.some(isImageFile)) return false
              e.preventDefault()
              const pos = vw.posAtCoords({ x: e.clientX, y: e.clientY }) ?? vw.state.selection.main.from
              return startUpload(vw, files, pos)
            },
          }),
        ],
      }),
    })
    view.current = v
    if (autoFocus) v.focus()
    return () => v.destroy()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // External replacement (restore version, reload after conflict).
  useEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value])

  const btn = (label: string, Icon: typeof Bold, fn: (v: EditorView) => void) => (
    <button type="button" title={label} aria-label={label} className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70"
      onMouseDown={(e) => { e.preventDefault(); if (view.current) fn(view.current) }}>
      <Icon size={15} />
    </button>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-0.5 border-b border-zinc-200 px-2 py-1">
        {btn('Heading', Heading2, (v) => linePrefix(v, '## '))}
        {btn(`Bold (${shortcut('Ctrl+B')})`, Bold, (v) => wrap(v, '**'))}
        {btn(`Italic (${shortcut('Ctrl+I')})`, Italic, (v) => wrap(v, '_'))}
        {btn('Inline code', Code, (v) => wrap(v, '`'))}
        {btn('Checklist item', ListChecks, (v) => linePrefix(v, '- [ ] '))}
        {btn(`Page link (${shortcut('Ctrl+K')})`, Link2, (v) => wrap(v, '[[', ']]', 'Page'))}
        {btn('Code block', SquareDashed, (v) => wrap(v, '\n```bash\n', '\n```\n', 'command'))}
        {btn('Mermaid diagram', Network, (v) => wrap(v, '\n```mermaid\n', '\n```\n', 'flowchart LR\n  A[User] --> B[Caddy] --> C[workdesk]'))}
        {onUpload && btn('Image (or paste / drop one)', ImagePlus, () => fileInput.current?.click())}
        {onUpload && (
          <input ref={fileInput} type="file" accept="image/*,.heic,.heif" multiple hidden
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (view.current && files.length) startUpload(view.current, files, view.current.state.selection.main.from)
            }} />
        )}
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-auto" />
    </div>
  )
}
