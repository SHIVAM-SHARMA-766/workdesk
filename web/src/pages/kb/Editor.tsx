import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { tags as t } from '@lezer/highlight'
import { Bold, Code, Heading2, Italic, Link2, ListChecks, Network, SquareDashed } from 'lucide-react'
import { useEffect, useRef } from 'react'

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

export default function Editor({ value, onChange, autoFocus }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const changeRef = useRef(onChange)
  changeRef.current = onChange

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
          placeholder('Write in Markdown…  [[Page]] links pages, [[ticket:12]] / [[issue:WD-3]] mention work'),
          keymap.of([
            { key: 'Mod-b', run: (vw) => { wrap(vw, '**'); return true } },
            { key: 'Mod-i', run: (vw) => { wrap(vw, '_'); return true } },
            { key: 'Mod-k', run: (vw) => { wrap(vw, '[[', ']]', 'Page'); return true } },
            indentWithTab, ...defaultKeymap, ...historyKeymap,
          ]),
          theme,
          EditorView.updateListener.of((u) => { if (u.docChanged) changeRef.current(u.state.doc.toString()) }),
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
    <button type="button" title={label} aria-label={label} className="rounded p-1.5 text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
      onMouseDown={(e) => { e.preventDefault(); if (view.current) fn(view.current) }}>
      <Icon size={15} />
    </button>
  )

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-0.5 border-b border-zinc-200 px-2 py-1 dark:border-zinc-800">
        {btn('Heading', Heading2, (v) => linePrefix(v, '## '))}
        {btn('Bold (Ctrl+B)', Bold, (v) => wrap(v, '**'))}
        {btn('Italic (Ctrl+I)', Italic, (v) => wrap(v, '_'))}
        {btn('Inline code', Code, (v) => wrap(v, '`'))}
        {btn('Checklist item', ListChecks, (v) => linePrefix(v, '- [ ] '))}
        {btn('Wiki link (Ctrl+K)', Link2, (v) => wrap(v, '[[', ']]', 'Page'))}
        {btn('Code block', SquareDashed, (v) => wrap(v, '\n```bash\n', '\n```\n', 'command'))}
        {btn('Mermaid diagram', Network, (v) => wrap(v, '\n```mermaid\n', '\n```\n', 'flowchart LR\n  A[User] --> B[Caddy] --> C[workdesk]'))}
      </div>
      <div ref={host} className="min-h-0 flex-1 overflow-auto" />
    </div>
  )
}
