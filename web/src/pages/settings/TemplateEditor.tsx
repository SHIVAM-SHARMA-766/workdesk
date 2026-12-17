import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MessageSquareText, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { EditorHeader, SaveBar } from '../../components/EditorPage'
import { del, get, patch, post } from '../../lib/api'
import { useAutoGrow } from '../../lib/autogrow'
import { TEMPLATE_VARS } from '../../lib/templateVars'
import type { ReplyTemplate } from '../../lib/types'

const VAR_LABEL: Record<string, string> = {
  '{{requester.first_name}}': 'First name', '{{requester.name}}': 'Full name', '{{requester.email}}': 'Their email',
  '{{ticket.subject}}': 'Ticket subject', '{{mailbox.email}}': 'Mailbox address',
}

// One reply template on its own page.
export function TemplateEditor() {
  const { templateId } = useParams()
  const isNew = templateId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const state = useLocation().state as { starter?: { name: string; body: string }; folder?: string } | null
  const starter = state?.starter
  const list = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const existing = list.data?.items.find((t) => String(t.id) === templateId)
  const [name, setName] = useState(starter?.name ?? '')
  const [body, setBody] = useState(starter?.body ?? '')
  const [folder, setFolder] = useState(state?.folder ?? '')
  const [loaded, setLoaded] = useState(isNew)
  const [saved, setSaved] = useState(false)
  const area = useAutoGrow<HTMLTextAreaElement>(body)
  const caret = useRef<number | null>(null)
  useEffect(() => {
    if (!loaded && existing) { setName(existing.name); setBody(existing.body); setFolder(existing.folder); setLoaded(true) }
  }, [existing, loaded])

  const refresh = () => qc.invalidateQueries({ queryKey: ['reply-templates'] })
  const save = useMutation({
    mutationFn: () => isNew ? post<ReplyTemplate>('/api/reply-templates', { name, body, folder }) : patch<ReplyTemplate>(`/api/reply-templates/${templateId}`, { name, body, folder }),
    onSuccess: (t) => { refresh(); setFolder(t.folder); if (isNew) nav(`/settings/templates/${t.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/reply-templates/${templateId}`), onSuccess: () => { refresh(); nav('/settings/templates') } })

  if (!isNew && list.isPending) return <div className="p-8 text-sm text-zinc-500">Loading…</div>
  if (!isNew && !existing) return <div className="p-8 text-sm">This template no longer exists. <Link to="/settings/templates" className="text-brand-600">Back to templates</Link></div>

  const insert = (v: string) => {
    const el = area.current
    const at = caret.current ?? el?.selectionStart ?? body.length
    const next = body.slice(0, at) + v + body.slice(at)
    setBody(next)
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(at + v.length, at + v.length); caret.current = at + v.length } })
  }
  const problems = [!name.trim() && 'Give the template a name.', !body.trim() && 'Write the reply.'].filter(Boolean) as string[]
  const dirty = existing ? name !== existing.name || body !== existing.body || folder.trim() !== existing.folder : !!name.trim() || !!body.trim()
  const folders = [...new Set((list.data?.items ?? []).map((t) => t.folder).filter(Boolean))]
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problems.length) save.mutate() }

  return (
    <div className="mx-auto max-w-6xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Reply templates', to: '/settings/templates' }]} current={isNew ? 'New template' : existing?.name}
        icon={<MessageSquareText size={22} />} title={<span className="min-w-0 max-w-full truncate">{isNew ? 'New template' : existing?.name}</span>}
        subtitle="Insert it from the reply box on any ticket. Variables such as First name are filled in for each customer." />
      <form id="template-form" onSubmit={submit} className="max-w-3xl space-y-5">
        <div>
          <label className="label" htmlFor="tpl-name">Name</label>
          <input id="tpl-name" className="input" maxLength={100} placeholder="e.g. Refund: confirm details" value={name} onChange={(e) => setName(e.target.value)} />
          <p className="mt-1 text-xs text-zinc-500">Agents pick templates by this name.</p>
        </div>
        <div>
          <label className="label" htmlFor="tpl-folder">Folder <span className="font-normal text-zinc-400">(optional)</span></label>
          <input id="tpl-folder" className="input sm:max-w-sm" maxLength={60} list="tpl-folders" placeholder="e.g. Billing" value={folder} onChange={(e) => setFolder(e.target.value)} autoComplete="off" />
          <datalist id="tpl-folders">{folders.map((f) => <option key={f} value={f} />)}</datalist>
          {folders.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label="Existing folders">
              {folders.map((f) => (
                <button key={f} type="button" aria-pressed={folder.trim().toLowerCase() === f.toLowerCase()}
                  className={`rounded-full border px-2 py-0.5 text-xs ${folder.trim().toLowerCase() === f.toLowerCase() ? 'border-brand-300 bg-brand-50 text-brand-700' : 'border-zinc-200 text-zinc-600 hover:border-zinc-300'}`}
                  onClick={() => setFolder(folder.trim().toLowerCase() === f.toLowerCase() ? '' : f)}>{f}</button>
              ))}
            </div>
          )}
          <p className="mt-1 text-xs text-zinc-500">Groups templates in Settings and in the reply box’s Insert menu. Type a new name to start a folder.</p>
        </div>
        <div>
          <label className="label" htmlFor="tpl-body">Reply</label>
          <textarea id="tpl-body" ref={area} className="input min-h-48 resize-none leading-relaxed" value={body}
            onChange={(e) => setBody(e.target.value)} onSelect={(e) => { caret.current = e.currentTarget.selectionStart }}
            placeholder={'Hi {{requester.first_name}},\n\n…'} />
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-zinc-500">Insert:</span>
            {TEMPLATE_VARS.map((v) => (
              <button key={v} type="button" className="rounded-full bg-violet-50 px-2 py-0.5 text-xs font-medium text-violet-700 hover:bg-violet-100" onClick={() => insert(v)} title={v}>
                {VAR_LABEL[v] ?? v}
              </button>
            ))}
          </div>
        </div>
      </form>
      <SaveBar form="template-form" label={isNew ? 'Create template' : 'Save changes'} pending={save.isPending} disabled={problems.length > 0}
        dirty={dirty} isNew={isNew} saved={saved} problem={(name || body || save.isError) && problems.length ? problems[0] : null} cancelTo="/settings/templates"
        onDelete={!isNew ? () => remove.mutate() : undefined} deleteLabel={<><Trash2 size={14} />Delete</>} deleteConfirm="Click again to delete"
        error={save.error || remove.error} />
    </div>
  )
}
