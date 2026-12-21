import { Pencil } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { shortcut } from '../../lib/keys'
import { ago, fullTime } from '../../lib/format'

// A contact's or company's standing notes ("Prefers phone calls", "Renews in
// March"): read as text, edited in place, with who changed them last.
export function NoteBox({ label, value, at, by, onSave, canEdit = true, placeholder, empty, testId }: {
  label: string; value: string; at: string | null; by: string
  onSave: (v: string) => Promise<unknown>; canEdit?: boolean; placeholder?: string; empty?: string; testId?: string
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  useEffect(() => { if (!editing) setDraft(value) }, [value, editing])
  useEffect(() => { if (editing) { const el = box.current; el?.focus(); el?.setSelectionRange(el.value.length, el.value.length) } }, [editing])

  const save = async () => {
    if (draft.trim() === value.trim()) { setEditing(false); return }
    setSaving(true); setError(null)
    try { await onSave(draft.trim()); setEditing(false) } catch (e) { setError(e) } finally { setSaving(false) }
  }
  const cancel = () => { setDraft(value); setEditing(false); setError(null) }

  return (
    <div data-testid={testId}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="label mb-0">{label}</span>
        {canEdit && !editing && (
          <button type="button" className="flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline" onClick={() => setEditing(true)} aria-label={`${value ? 'Edit' : 'Add'} ${label.toLowerCase()}`}>
            <Pencil size={11} />{value ? 'Edit' : 'Add'}
          </button>
        )}
      </div>
      {editing ? (
        <>
          <textarea ref={box} className="input min-h-24 py-1.5 text-sm" value={draft} placeholder={placeholder} aria-label={label} maxLength={20000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel() }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() }
            }} />
          <div className="mt-1.5 flex items-center gap-2">
            <button type="button" className="btn-primary py-1 text-xs" disabled={saving} onClick={save} title={shortcut('Ctrl+Enter')}>{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn-ghost py-1 text-xs" disabled={saving} onClick={cancel}>Cancel</button>
          </div>
          <FormError error={error} />
        </>
      ) : value ? (
        <p className="whitespace-pre-wrap break-words rounded-md bg-amber-50 px-2.5 py-2 text-sm text-zinc-800 ring-1 ring-amber-200/70">{value}</p>
      ) : (
        <p className="text-xs text-zinc-500">{empty ?? 'No notes yet.'}</p>
      )}
      {!editing && at && (
        <p className="mt-1 text-[11px] text-zinc-400" title={fullTime(at)}>{value ? 'Updated' : 'Cleared'} {ago(at)}{by && ` by ${by}`}</p>
      )}
    </div>
  )
}
