import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, MessageSquareText, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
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
  const starter = (useLocation().state as { starter?: { name: string; body: string } } | null)?.starter
  const list = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const existing = list.data?.items.find((t) => String(t.id) === templateId)
  const [name, setName] = useState(starter?.name ?? '')
  const [body, setBody] = useState(starter?.body ?? '')
  const [loaded, setLoaded] = useState(isNew)
  const [saved, setSaved] = useState(false)
  const area = useAutoGrow<HTMLTextAreaElement>(body)
  const caret = useRef<number | null>(null)
  useEffect(() => {
    if (!loaded && existing) { setName(existing.name); setBody(existing.body); setLoaded(true) }
  }, [existing, loaded])

  const refresh = () => qc.invalidateQueries({ queryKey: ['reply-templates'] })
  const save = useMutation({
    mutationFn: () => isNew ? post<ReplyTemplate>('/api/reply-templates', { name, body }) : patch<ReplyTemplate>(`/api/reply-templates/${templateId}`, { name, body }),
    onSuccess: (t) => { refresh(); if (isNew) nav(`/settings/templates/${t.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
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
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problems.length) save.mutate() }

  return (
    <div className="mx-auto max-w-6xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/templates" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Reply templates</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New template' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><MessageSquareText size={22} /></span>
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight md:text-2xl">{isNew ? 'New template' : existing?.name}</h1>
          <p className="mt-1 text-sm text-zinc-500">Insert it from the reply box on any ticket. Variables such as First name are filled in for each customer.</p>
        </div>
      </header>
      <form onSubmit={submit} className="max-w-3xl space-y-5">
        <div>
          <label className="label" htmlFor="tpl-name">Name</label>
          <input id="tpl-name" className="input" maxLength={100} placeholder="e.g. Refund: confirm details" value={name} onChange={(e) => setName(e.target.value)} />
          <p className="mt-1 text-xs text-zinc-500">Agents pick templates by this name.</p>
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
        {problems.length > 0 && (name || body) && <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        <FormError error={save.error || remove.error} />
        <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4">
          <button className="btn-primary" disabled={problems.length > 0 || save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create template' : 'Save changes'}</button>
          <Link to="/settings/templates" className="btn-ghost">Cancel</Link>
          {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span>}
          {!isNew && (
            <ConfirmButton className="btn-ghost ml-auto text-red-600" onConfirm={() => remove.mutate()} confirmLabel="Click again to delete">
              <Trash2 size={14} />Delete
            </ConfirmButton>
          )}
        </div>
      </form>
    </div>
  )
}
