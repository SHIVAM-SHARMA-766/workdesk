import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Mail, Pencil, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import type { Mailbox, ProjectCount, TicketGroup } from '../../lib/types'
import { suggestKey } from '../../lib/projectKey'
import { useGroups, useProjectCounts } from '../tickets/shared'

const SWATCHES = ['#24292f', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#64748b']

// Projects (shared with Boards) and the ticket groups inside each one.
export function ProjectsSection() {
  const projects = useProjectCounts()
  const groups = useGroups()
  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const [params] = useSearchParams()
  const focus = Number(params.get('project')) || 0
  const [creating, setCreating] = useState(false)
  useEffect(() => { if (focus) document.getElementById(`project-${focus}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }) }, [focus, projects.data])

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">{projects.data ? `${projects.data.items.length} project${projects.data.items.length === 1 ? '' : 's'}` : 'Loading…'}</p>
        {!creating && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={14} />New project</button>}
      </div>
      {creating && <NewProject onDone={() => setCreating(false)} />}
      {projects.data?.items.map((p) => (
        <ProjectCard key={p.project_id} p={p} focus={focus === p.project_id}
          groups={(groups.data?.items ?? []).filter((g) => g.project_id === p.project_id)}
          mailboxes={(mailboxes.data?.items ?? []).filter((m) => m.project_id === p.project_id)} />
      ))}
    </div>
  )
}

function NewProject({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [touched, setTouched] = useState(false)
  const existing = useProjectCounts()
  const autoKey = suggestKey(name, existing.data?.items.map((p) => p.key))
  const create = useMutation({
    mutationFn: () => post('/api/ticket-projects', { name: name.trim(), key: (touched ? key : autoKey) || undefined }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['project-counts'] }); onDone() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  return (
    <form onSubmit={submit} className="card flex flex-wrap items-end gap-3 p-4">
      <div className="min-w-48 flex-1"><label className="label" htmlFor="np-name">Project name</label>
        <input id="np-name" autoFocus className="input" required maxLength={100} placeholder="Suzuki Digital" value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="w-32"><label className="label" htmlFor="np-key">Key</label>
        <input id="np-key" className="input font-mono uppercase" maxLength={10} value={touched ? key : autoKey} onChange={(e) => { setTouched(true); setKey(e.target.value.toUpperCase()) }} /></div>
      <button className="btn-primary" disabled={create.isPending || !name.trim()}>Create</button>
      <button type="button" className="btn-ghost" onClick={onDone}>Cancel</button>
      <p className="w-full text-xs text-zinc-500">A project does not need a mailbox. Point a mailbox at it in Mailboxes, or route tickets here with rules. Boards are separate; any ticket can still become a board issue.</p>
      <div className="w-full"><FormError error={create.error} /></div>
    </form>
  )
}

function ProjectCard({ p, groups, mailboxes, focus }: { p: ProjectCount; groups: TicketGroup[]; mailboxes: Mailbox[]; focus: boolean }) {
  const qc = useQueryClient()
  const refresh = () => ['ticket-groups', 'project-counts', 'tickets', 'rules'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  const [name, setName] = useState('')
  const [color, setColor] = useState(SWATCHES[(groups.length * 3) % SWATCHES.length])
  const [editing, setEditing] = useState(false)
  const [pname, setPname] = useState(p.name)
  const [pcolor, setPcolor] = useState(p.color)
  const saveP = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/ticket-projects/${p.project_id}`, b), onSuccess: () => { setEditing(false); refresh() } })
  const delP = useMutation({ mutationFn: () => del(`/api/ticket-projects/${p.project_id}`), onSuccess: refresh })
  const add = useMutation({
    mutationFn: () => post('/api/ticket-groups', { project_id: p.project_id, name: name.trim(), color }),
    onSuccess: () => { setName(''); setColor(SWATCHES[((groups.length + 1) * 3) % SWATCHES.length]); refresh() },
  })
  return (
    <section id={`project-${p.project_id}`} className={`card scroll-mt-6 overflow-hidden ${focus ? 'ring-2 ring-brand-500' : ''}`}>
      <header className="flex flex-wrap items-center gap-3 border-b border-zinc-100 px-5 py-4 dark:border-zinc-800">
        {editing ? (
          <form className="flex flex-1 flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); saveP.mutate({ name: pname, color: pcolor }) }}>
            <ColorDot value={pcolor} onChange={setPcolor} />
            <input className="input w-56 py-1" value={pname} maxLength={100} onChange={(e) => setPname(e.target.value)} aria-label="Project name" />
            <button className="btn-primary px-2 py-1" aria-label="Save project"><Check size={14} /></button>
            <button type="button" className="btn-ghost px-2 py-1" onClick={() => setEditing(false)} aria-label="Cancel"><X size={14} /></button>
          </form>
        ) : (
          <>
            <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>
            <h3 className="font-semibold">{p.name}</h3>
            <span className="text-xs text-zinc-500">{p.open} open ticket{p.open === 1 ? '' : 's'}</span>
            <div className="ml-auto flex items-center gap-1 text-xs">
              <Link to={`/tickets?view=active&project=${p.project_id}`} className="btn-ghost px-2 py-1 text-brand-600">Open tickets</Link>
              <button className="btn-ghost p-1.5" onClick={() => setEditing(true)} aria-label={`Rename ${p.name}`} title="Rename or recolour"><Pencil size={13} /></button>
              <button className="btn-ghost px-2 py-1" title="Hide from lists; tickets are kept"
                onClick={() => confirm(`Archive "${p.name}"? It disappears from lists; its tickets are kept.`) && saveP.mutate({ archived: true })}>Archive</button>
              <button className="btn-ghost p-1.5 text-red-600" aria-label={`Delete ${p.name}`}
                onClick={() => confirm(`Delete "${p.name}"? Only empty projects can be deleted.`) && delP.mutate()}><Trash2 size={13} /></button>
            </div>
          </>
        )}
      </header>
      <div className="px-5 py-3 text-xs text-zinc-500">
        {mailboxes.length
          ? <p className="flex flex-wrap items-center gap-1.5"><Mail size={12} />Default project for {mailboxes.map((m) => <span key={m.id} className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">{m.email}</span>)}</p>
          : <p>No mailbox feeds this project. Tickets arrive here by rules or by moving them.</p>}
        <FormError error={saveP.error || delP.error} />
      </div>
      <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
        {groups.map((g) => <GroupRow key={g.id} g={g} onChange={refresh} />)}
        <li className="flex items-center gap-3 px-5 py-2.5 text-sm text-zinc-500">
          <span className="h-3 w-3 rounded-full border border-dashed border-zinc-400" />
          <span className="flex-1 italic">Ungrouped</span>
          <span className="text-xs">{p.ungrouped} open · tickets no rule matched</span>
        </li>
      </ul>
      <form className="flex flex-wrap items-center gap-2 border-t border-zinc-100 bg-zinc-50/60 px-5 py-3 dark:border-zinc-800 dark:bg-zinc-900/40"
        onSubmit={(e) => { e.preventDefault(); if (name.trim()) add.mutate() }}>
        <ColorDot value={color} onChange={setColor} />
        <input className="input max-w-xs flex-1 py-1.5" placeholder="New group, e.g. GitHub" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} aria-label={`New group in ${p.name}`} />
        <button className="btn-primary py-1.5" disabled={!name.trim() || add.isPending}><Plus size={14} />Add group</button>
        <FormError error={add.error} />
      </form>
    </section>
  )
}

function GroupRow({ g, onChange }: { g: TicketGroup; onChange: () => void }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(g.name)
  const [desc, setDesc] = useState(g.description)
  const [color, setColor] = useState(g.color)
  const save = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/ticket-groups/${g.id}`, b), onSuccess: () => { setEditing(false); onChange() } })
  const remove = useMutation({ mutationFn: () => del(`/api/ticket-groups/${g.id}`), onSuccess: onChange })
  if (editing) {
    return (
      <li className="flex flex-wrap items-center gap-2 px-5 py-2.5">
        <ColorDot value={color} onChange={setColor} />
        <input className="input w-44 py-1" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Group name" />
        <input className="input min-w-40 flex-1 py-1" value={desc} maxLength={300} placeholder="What goes here (optional)" onChange={(e) => setDesc(e.target.value)} aria-label="Group description" />
        <button className="btn-primary px-2 py-1" onClick={() => save.mutate({ name, description: desc, color })} aria-label="Save group"><Check size={14} /></button>
        <button className="btn-ghost px-2 py-1" onClick={() => setEditing(false)} aria-label="Cancel"><X size={14} /></button>
        <FormError error={save.error} />
      </li>
    )
  }
  return (
    <li className="group flex items-center gap-3 px-5 py-2.5 text-sm">
      <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: g.color }} />
      <div className="min-w-0 flex-1">
        <Link to={`/tickets?view=active&project=${g.project_id}&group=${g.id}`} className="font-medium hover:underline">{g.name}</Link>
        {g.description && <p className="truncate text-xs text-zinc-500">{g.description}</p>}
      </div>
      <span className="text-xs text-zinc-500">{g.open} open · {g.total} total</span>
      <button className="btn-ghost p-1.5 opacity-60 group-hover:opacity-100" onClick={() => setEditing(true)} aria-label={`Edit ${g.name}`}><Pencil size={13} /></button>
      <button className="btn-ghost p-1.5 text-red-600 opacity-60 group-hover:opacity-100" aria-label={`Delete ${g.name}`}
        onClick={() => confirm(`Delete group "${g.name}"? Its ${g.total} tickets stay in the project, ungrouped.`) && remove.mutate()}><Trash2 size={13} /></button>
    </li>
  )
}

function ColorDot({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <button type="button" className="h-6 w-6 rounded-full border-2 border-white shadow ring-1 ring-zinc-300 dark:border-zinc-900 dark:ring-zinc-700" style={{ background: value }}
        onClick={() => setOpen((v) => !v)} aria-label="Pick colour" />
      {open && (
        <div className="card absolute left-0 top-8 z-20 grid w-44 grid-cols-5 gap-1.5 p-2 shadow-lg">
          {SWATCHES.map((c) => (
            <button key={c} type="button" className={`h-6 w-6 rounded-full ${c === value ? 'ring-2 ring-brand-500 ring-offset-2 dark:ring-offset-zinc-900' : ''}`} style={{ background: c }}
              onClick={() => { onChange(c); setOpen(false) }} aria-label={c} />
          ))}
        </div>
      )}
    </div>
  )
}
