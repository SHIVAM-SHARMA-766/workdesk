import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Archive, Check, ChevronLeft, ChevronRight, ClipboardList, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, patch, post } from '../../../lib/api'
import { KINDS, KIND_LABEL, useFields } from '../../../lib/fields'
import type { FieldChoice, FieldKind, TicketField } from '../../../lib/types'
import { FieldInput } from '../../tickets/FieldInput'
import { useProjectCounts } from '../../tickets/shared'

interface Draft { label: string; kind: FieldKind; help: string; choices: FieldChoice[]; required: boolean; filters: boolean; allProjects: boolean; projects: number[] }

const blank: Draft = { label: '', kind: 'dropdown', help: '', choices: [{ id: '', label: '' }], required: false, filters: true, allProjects: true, projects: [] }
const hasChoices = (k: FieldKind) => k === 'dropdown' || k === 'multi'

// Create or change one ticket field on its own page, with a live preview of
// how it looks on a ticket.
export function FieldEditor() {
  const { fieldId } = useParams()
  const isNew = !fieldId || fieldId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const all = useFields(true)
  const projects = useProjectCounts()
  const existing = isNew ? undefined : all.data?.find((f) => String(f.id) === fieldId)
  const [d, setD] = useState<Draft>(blank)
  const [preview, setPreview] = useState<unknown>(null)
  const [saved, setSaved] = useState(false)
  const [bulk, setBulk] = useState<string | null>(null)
  useEffect(() => {
    if (!existing) return
    setD({
      label: existing.label, kind: existing.kind, help: existing.help, choices: existing.choices.length ? existing.choices : [{ id: '', label: '' }],
      required: existing.required_on_resolve, filters: existing.in_filters, allProjects: existing.project_ids === null, projects: existing.project_ids ?? [],
    })
  }, [existing?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))
  const setChoice = (i: number, label: string) => set({ choices: d.choices.map((c, j) => (j === i ? { ...c, label } : c)) })
  const moveChoice = (i: number, dir: -1 | 1) => { const c = [...d.choices]; [c[i], c[i + dir]] = [c[i + dir], c[i]]; set({ choices: c }) }
  const removed = existing ? existing.choices.filter((c) => !d.choices.some((n) => n.id === c.id)) : []

  const cleanChoices = d.choices.map((c) => ({ ...c, label: c.label.trim() })).filter((c) => c.label)
  const dupes = cleanChoices.filter((c, i) => cleanChoices.findIndex((x) => x.label.toLowerCase() === c.label.toLowerCase()) !== i)
  const problems: string[] = []
  if (!d.label.trim()) problems.push('Give the field a name.')
  if (hasChoices(d.kind) && cleanChoices.length === 0) problems.push('Add at least one choice.')
  if (dupes.length) problems.push(`“${dupes[0].label}” appears twice.`)
  if (!d.allProjects && d.projects.length === 0) problems.push('Pick at least one project, or use all projects.')

  const body = () => ({
    label: d.label.trim(), help: d.help.trim(), required_on_resolve: d.required, in_filters: d.filters,
    all_projects: d.allProjects, project_ids: d.allProjects ? [] : d.projects,
    ...(hasChoices(d.kind) ? { choices: cleanChoices } : {}),
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['ticket-fields'] })
  const save = useMutation({
    mutationFn: () => isNew ? post<TicketField>('/api/ticket-fields', { ...body(), kind: d.kind }) : patch<TicketField>(`/api/ticket-fields/${fieldId}`, body()),
    onSuccess: (f) => { refresh(); if (isNew) nav(`/settings/ticket-fields/${f.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const archive = useMutation({ mutationFn: (on: boolean) => patch(`/api/ticket-fields/${fieldId}`, { archived: on }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/ticket-fields/${fieldId}`), onSuccess: () => { refresh(); nav('/settings/ticket-fields') } })

  const previewField: TicketField = useMemo(() => ({
    id: 0, system_key: '', label: d.label || 'Field name', kind: d.kind, choices: cleanChoices.map((c, i) => ({ id: c.id || `p${i}`, label: c.label })),
    help: d.help, required_on_resolve: d.required, in_filters: d.filters, project_ids: null, position: 0, archived: false, used: 0, created_at: '',
  }), [d]) // eslint-disable-line react-hooks/exhaustive-deps

  const addLines = () => {
    // Skip blanks and anything already listed (case-insensitive), including repeats in the paste.
    const next = d.choices.filter((c) => c.label.trim())
    const seen = new Set(next.map((c) => c.label.trim().toLowerCase()))
    for (const line of (bulk ?? '').split('\n').map((l) => l.trim().slice(0, 60)).filter(Boolean)) {
      if (seen.has(line.toLowerCase())) continue
      seen.add(line.toLowerCase())
      next.push({ id: '', label: line })
    }
    set({ choices: next.length ? next : [{ id: '', label: '' }] })
    setBulk(null)
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (problems.length === 0) save.mutate() }

  if (!isNew && all.data && !existing) return <div className="p-8"><p className="text-sm">This field no longer exists.</p><Link to="/settings/ticket-fields" className="text-sm text-brand-600">Back to ticket fields</Link></div>

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/ticket-fields" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Ticket fields</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New field' : existing?.label}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><ClipboardList size={22} /></span>
        <div>
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight">
            {isNew ? 'New ticket field' : existing?.label ?? '…'}
            {existing?.system_key && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">Built in</span>}
            {existing?.archived && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">Archived</span>}
          </h1>
          <p className="mt-1 text-sm text-zinc-500">{isNew ? 'It appears in every ticket’s fields panel, after the built-in fields.' : `${KIND_LABEL[existing?.kind ?? 'text']} · on ${existing?.used ?? 0} ticket${existing?.used === 1 ? '' : 's'}`}</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Field details">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="fd-label">Name</label>
              <input id="fd-label" className="input" maxLength={60} required value={d.label} onChange={(e) => set({ label: e.target.value })} autoFocus={isNew} placeholder="e.g. Environment" />
            </div>
            <div>
              <label className="label" htmlFor="fd-help">Help text <span className="font-normal text-zinc-400">(optional)</span></label>
              <input id="fd-help" className="input" maxLength={300} value={d.help} onChange={(e) => set({ help: e.target.value })} placeholder="Shown under the field to agents" />
            </div>
          </div>

          <div>
            <p className="label">Kind</p>
            {isNew ? (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Kind">
                {KINDS.map((k) => {
                  const on = d.kind === k.key
                  return (
                    <button key={k.key} type="button" role="radio" aria-checked={on} onClick={() => { set({ kind: k.key }); setPreview(null) }}
                      className={`flex items-start gap-2.5 rounded-lg border p-3 text-left ${on ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-zinc-300'}`}>
                      <k.icon size={16} className={on ? 'mt-0.5 text-brand-600' : 'mt-0.5 text-zinc-400'} />
                      <span><span className="block text-sm font-medium">{k.label}</span><span className="block text-xs text-zinc-500">{k.hint}</span></span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-600">{KIND_LABEL[d.kind]} <span className="text-xs text-zinc-400">· the kind is fixed once a field exists</span></p>
            )}
          </div>

          {hasChoices(d.kind) && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <p className="label mb-0">Choices</p>
                {bulk === null && <button type="button" className="text-xs text-brand-600 hover:underline" onClick={() => setBulk('')}>Paste a list</button>}
              </div>
              {bulk !== null && (
                <div className="mb-2 rounded-lg border border-zinc-200 bg-zinc-50 p-2">
                  <textarea className="input min-h-24 bg-white text-sm" autoFocus value={bulk} onChange={(e) => setBulk(e.target.value)} placeholder={'One choice per line\nProduction\nStaging\nDev'} aria-label="Choices, one per line" />
                  <div className="mt-1.5 flex gap-2">
                    <button type="button" className="btn-primary py-1 text-xs" onClick={addLines}><Plus size={13} />Add these</button>
                    <button type="button" className="btn-ghost py-1 text-xs" onClick={() => setBulk(null)}>Cancel</button>
                  </div>
                </div>
              )}
              <ol className="space-y-1.5">
                {d.choices.map((c, i) => (
                  <li key={i} className="flex items-center gap-1.5">
                    <span className="w-5 text-right text-xs tabular-nums text-zinc-400">{i + 1}</span>
                    <input className={`input py-1.5 ${dupes.some((x) => x.label.toLowerCase() === c.label.trim().toLowerCase()) && c.label.trim() ? 'border-red-400' : ''}`}
                      maxLength={60} value={c.label} onChange={(e) => setChoice(i, e.target.value)} aria-label={`Choice ${i + 1}`}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); set({ choices: [...d.choices.slice(0, i + 1), { id: '', label: '' }, ...d.choices.slice(i + 1)] }) } }} />
                    <button type="button" className="rounded p-1 text-zinc-400 hover:bg-zinc-100 disabled:opacity-30" disabled={i === 0} onClick={() => moveChoice(i, -1)} aria-label={`Move choice ${i + 1} up`}><ArrowUp size={14} /></button>
                    <button type="button" className="rounded p-1 text-zinc-400 hover:bg-zinc-100 disabled:opacity-30" disabled={i === d.choices.length - 1} onClick={() => moveChoice(i, 1)} aria-label={`Move choice ${i + 1} down`}><ArrowDown size={14} /></button>
                    <button type="button" className="rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30" disabled={d.choices.length === 1}
                      onClick={() => set({ choices: d.choices.filter((_, j) => j !== i) })} aria-label={`Remove choice ${i + 1}`}><X size={14} /></button>
                  </li>
                ))}
              </ol>
              <button type="button" className="mt-2 flex items-center gap-1 text-sm text-brand-600 hover:underline" onClick={() => set({ choices: [...d.choices, { id: '', label: '' }] })}><Plus size={14} />Add choice</button>
              {removed.length > 0 && (
                <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  Removing {removed.map((c) => `“${c.label}”`).join(', ')} clears {removed.length === 1 ? 'it' : 'them'} from every ticket that has {removed.length === 1 ? 'it' : 'them'} when you save. Renaming a choice keeps it on tickets.
                </p>
              )}
            </div>
          )}

          <div>
            <p className="label">Projects</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm" role="radiogroup" aria-label="Projects">
              <label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name="fd-projects" checked={d.allProjects} onChange={() => set({ allProjects: true })} />All projects</label>
              <label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name="fd-projects" checked={!d.allProjects} onChange={() => set({ allProjects: false })} />Only these projects</label>
            </div>
            {!d.allProjects && (
              <div className="mt-2 grid gap-1 rounded-lg border border-zinc-200 p-2 sm:grid-cols-2">
                {projects.data?.items.map((p) => (
                  <label key={p.project_id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-zinc-50">
                    <input type="checkbox" checked={d.projects.includes(p.project_id)} aria-label={`Project ${p.name}`}
                      onChange={() => set({ projects: d.projects.includes(p.project_id) ? d.projects.filter((x) => x !== p.project_id) : [...d.projects, p.project_id] })} />
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />{p.name}
                  </label>
                ))}
              </div>
            )}
            <p className="mt-1 text-xs text-zinc-500">The field shows only on tickets in these projects (clients).</p>
          </div>

          <div className="space-y-2">
            <p className="label">Options</p>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3">
              <input type="checkbox" className="mt-0.5" checked={d.required} onChange={(e) => set({ required: e.target.checked })} />
              <span><span className="block text-sm font-medium">Required when resolving</span><span className="block text-xs text-zinc-500">Agents must fill it in before a ticket can be resolved or closed. Rules and auto-resolve are not held back.</span></span>
            </label>
            {(hasChoices(d.kind) || d.kind === 'checkbox') && (
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3">
                <input type="checkbox" className="mt-0.5" checked={d.filters} onChange={(e) => set({ filters: e.target.checked })} />
                <span><span className="block text-sm font-medium">Show in filters</span><span className="block text-xs text-zinc-500">Adds it to the ticket list’s Filters panel and to saved views.</span></span>
              </label>
            )}
          </div>

          {problems.length > 0 && (save.isError || d.label) && <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <FormError error={save.error} />
          <div className="flex items-center gap-3 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={problems.length > 0 || save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create field' : 'Save changes'}</button>
            <Link to="/settings/ticket-fields" className="btn-ghost">Cancel</Link>
            {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span>}
          </div>
        </form>

        <aside className="space-y-4">
          <section className="card p-4" aria-label="Preview">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Preview on a ticket</h2>
            <div className="mt-3">
              <label className="label flex items-center gap-1" htmlFor="field-0">{previewField.label}{d.required && <span className="text-red-500" aria-hidden>*</span>}</label>
              <FieldInput f={previewField} value={preview} onChange={setPreview} />
              {d.help && <p className="mt-1 text-xs text-zinc-500">{d.help}</p>}
            </div>
          </section>
          {existing && (
            <section className="card space-y-2 p-4 text-sm" aria-label="Field actions">
              {existing.archived
                ? <button className="btn-ghost w-full justify-start border border-zinc-200" onClick={() => archive.mutate(false)} disabled={archive.isPending}><RotateCcw size={14} />Restore field</button>
                : <ConfirmButton className="btn-ghost w-full justify-start" onConfirm={() => archive.mutate(true)} confirmLabel="Click again to archive"><Archive size={14} />Archive field</ConfirmButton>}
              <p className="text-[11px] leading-snug text-zinc-500">Archiving hides it from tickets and filters but keeps its values; restore brings it back.</p>
              {!existing.system_key && (
                <>
                  <ConfirmButton className="btn-ghost w-full justify-start text-red-600" onConfirm={() => remove.mutate()} confirmLabel={`Click again: deletes it from ${existing.used} ticket${existing.used === 1 ? '' : 's'}`}>
                    <Trash2 size={14} />Delete field
                  </ConfirmButton>
                  <p className="text-[11px] leading-snug text-zinc-500">Deleting removes the field and its values for good.</p>
                </>
              )}
              <FormError error={archive.error ?? remove.error} />
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}
