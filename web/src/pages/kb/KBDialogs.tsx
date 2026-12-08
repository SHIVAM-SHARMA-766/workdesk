import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, History, Link2, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { MarkdownView } from '../../components/MarkdownView'
import { del, get, patch, post } from '../../lib/api'
import { fullTime, relTime } from '../../lib/format'
import type { KBPage, KBSpace, KBTemplate, KBTreeNode, KBVersion, ShareLink } from '../../lib/types'

export function Modal({ title, onClose, children, wide }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className={`card flex max-h-[90vh] w-full flex-col shadow-2xl ${wide ? 'max-w-5xl' : 'max-w-lg'}`}>
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
          <h2 className="flex items-center gap-2 font-semibold">{title}</h2>
          <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  )
}

export function NewPageDialog({ spaceId, parentId, spaces, onClose, onCreated }: {
  spaceId: number; parentId?: number; spaces: KBSpace[]; onClose: () => void; onCreated: (p: KBPage) => void
}) {
  const qc = useQueryClient()
  const templates = useQuery({ queryKey: ['kb-templates'], queryFn: () => get<{ items: KBTemplate[] }>('/api/kb/templates') })
  const [title, setTitle] = useState('')
  const [space, setSpace] = useState(spaceId)
  const [template, setTemplate] = useState('')
  const create = useMutation({
    mutationFn: () => post<KBPage>('/api/kb/pages', { space_id: space, parent_id: space === spaceId ? parentId : undefined, title, template: template || undefined }),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['kb-tree'] }); qc.invalidateQueries({ queryKey: ['kb-spaces'] }); qc.invalidateQueries({ queryKey: ['kb-page'] }); onCreated(p) },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  return (
    <Modal title={parentId ? 'New subpage' : 'New page'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        <input className="input" autoFocus required maxLength={200} placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        {!parentId && (
          <select className="input" value={space} onChange={(e) => setSpace(Number(e.target.value))} aria-label="Space">
            {spaces.filter((s) => s.kind === 'normal').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        <div className="grid grid-cols-2 gap-2">
          <TemplateCard name="Blank" description="Start empty" active={template === ''} onClick={() => setTemplate('')} />
          {templates.data?.items.map((t) => (
            <TemplateCard key={t.key} name={t.name} description={t.description} active={template === t.key} onClick={() => setTemplate(t.key)} />
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button className="btn-primary" disabled={create.isPending}>Create</button>
          <FormError error={create.error} />
        </div>
      </form>
    </Modal>
  )
}

function TemplateCard({ name, description, active, onClick }: { name: string; description: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      className={`rounded-lg border p-2.5 text-left text-sm ${active ? 'border-brand-500 bg-brand-50 dark:bg-brand-500/10' : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-700'}`}>
      <p className="font-medium">{name}</p>
      <p className="text-xs text-zinc-500">{description}</p>
    </button>
  )
}

export function HistoryDialog({ pageId, onClose, onRestored }: { pageId: number; onClose: () => void; onRestored: () => void }) {
  const versions = useQuery({ queryKey: ['kb-versions', pageId], queryFn: () => get<{ items: KBVersion[] }>(`/api/kb/pages/${pageId}/versions`) })
  const [sel, setSel] = useState<number | null>(null)
  const chosen = sel ?? versions.data?.items[0]?.id ?? null
  const body = useQuery({ queryKey: ['kb-version', pageId, chosen], queryFn: () => get<KBVersion>(`/api/kb/pages/${pageId}/versions/${chosen}`), enabled: !!chosen })
  const restore = useMutation({ mutationFn: () => post(`/api/kb/pages/${pageId}/versions/${chosen}/restore`), onSuccess: () => { onRestored(); onClose() } })
  const latest = versions.data?.items[0]?.id
  return (
    <Modal title={<><History size={16} />Page history</>} onClose={onClose} wide>
      <div className="flex gap-4" style={{ minHeight: '60vh' }}>
        <ul className="w-56 shrink-0 space-y-0.5 border-r border-zinc-200 pr-3 text-sm dark:border-zinc-800">
          {versions.data?.items.map((v) => (
            <li key={v.id}>
              <button onClick={() => setSel(v.id)} className={`w-full rounded px-2 py-1.5 text-left ${chosen === v.id ? 'bg-zinc-200/70 dark:bg-zinc-800' : 'hover:bg-zinc-100 dark:hover:bg-zinc-800/60'}`}>
                <span className="block">{fullTime(v.updated_at)}</span>
                <span className="text-xs text-zinc-500">v{v.version}{v.id === latest ? ' · current' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1">
          {body.data && (
            <>
              <div className="mb-3 flex items-center justify-between">
                <h3 className="font-semibold">{body.data.title}</h3>
                {chosen !== latest && <button className="btn-primary py-1" disabled={restore.isPending} onClick={() => restore.mutate()}>Restore this version</button>}
              </div>
              <MarkdownView source={body.data.body ?? ''} />
            </>
          )}
          <FormError error={restore.error} />
        </div>
      </div>
    </Modal>
  )
}

export function ShareDialog({ pageId, onClose }: { pageId: number; onClose: () => void }) {
  const qc = useQueryClient()
  const shares = useQuery({ queryKey: ['kb-shares', pageId], queryFn: () => get<{ items: ShareLink[] }>(`/api/kb/pages/${pageId}/shares`) })
  const [days, setDays] = useState(7)
  const [fresh, setFresh] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const create = useMutation({
    mutationFn: () => post<ShareLink>(`/api/kb/pages/${pageId}/shares`, { days }),
    onSuccess: (l) => { setFresh(l.url ?? null); qc.invalidateQueries({ queryKey: ['kb-shares', pageId] }) },
  })
  const revoke = useMutation({ mutationFn: (id: number) => del(`/api/kb/shares/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['kb-shares', pageId] }) })
  const now = Date.now()
  return (
    <Modal title={<><Link2 size={16} />Share read-only</>} onClose={onClose}>
      <p className="text-sm text-zinc-500">Anyone with the link can read this page (not edit it, and not see other pages). Links to your other pages show as plain text.</p>
      <div className="mt-4 flex items-center gap-2">
        <select className="input w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Expiry">
          {[1, 7, 30, 90].map((d) => <option key={d} value={d}>Expires in {d} day{d > 1 ? 's' : ''}</option>)}
        </select>
        <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>Create link</button>
      </div>
      {fresh && (
        <div className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm dark:bg-emerald-950/40">
          <p className="mb-1 text-xs text-emerald-800 dark:text-emerald-200">Copy it now. It will not be shown again.</p>
          <div className="flex gap-2">
            <input className="input font-mono text-xs" readOnly value={fresh} onFocus={(e) => e.target.select()} />
            <button className="btn-ghost" onClick={() => { navigator.clipboard.writeText(fresh); setCopied(true) }}><Copy size={14} />{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </div>
      )}
      <FormError error={create.error || revoke.error} />
      {(shares.data?.items.length ?? 0) > 0 && (
        <ul className="mt-5 divide-y divide-zinc-100 text-sm dark:divide-zinc-800">
          {shares.data!.items.map((s) => {
            const dead = !!s.revoked_at || new Date(s.expires_at).getTime() < now
            return (
              <li key={s.id} className={`flex items-center gap-2 py-2 ${dead ? 'text-zinc-400' : ''}`}>
                <span className="flex-1">
                  Created {relTime(s.created_at)} ago · {s.revoked_at ? 'revoked' : dead ? 'expired' : `expires ${new Date(s.expires_at).toLocaleDateString()}`}
                  <span className="block text-xs text-zinc-500">{s.views} view{s.views === 1 ? '' : 's'}{s.last_viewed_at && `, last ${relTime(s.last_viewed_at)} ago`}</span>
                </span>
                {!dead && <button className="btn-ghost py-1 text-red-600" onClick={() => revoke.mutate(s.id)}>Revoke</button>}
              </li>
            )
          })}
        </ul>
      )}
    </Modal>
  )
}

export function MoveDialog({ page, spaces, onClose, onMoved }: { page: KBPage; spaces: KBSpace[]; onClose: () => void; onMoved: () => void }) {
  const [space, setSpace] = useState(page.space_id)
  const [parent, setParent] = useState<number>(page.parent_id ?? 0)
  const tree = useQuery({ queryKey: ['kb-tree', space], queryFn: () => get<{ items: KBTreeNode[] }>(`/api/kb/spaces/${space}/tree`) })
  const move = useMutation({
    mutationFn: () => patch(`/api/kb/pages/${page.id}`,
      space !== page.space_id ? { space_id: space, ...(parent ? { parent_id: parent } : {}) } : { parent_id: parent }),
    onSuccess: () => { onMoved(); onClose() },
  })
  return (
    <Modal title="Move page" onClose={onClose}>
      <div className="space-y-3">
        <select className="input" value={space} onChange={(e) => { setSpace(Number(e.target.value)); setParent(0) }} aria-label="Space">
          {spaces.filter((s) => s.kind !== 'journal').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <select className="input" value={parent} onChange={(e) => setParent(Number(e.target.value))} aria-label="Parent">
          <option value={0}>Top level</option>
          {tree.data?.items.filter((n) => n.id !== page.id).map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
        </select>
        <button className="btn-primary" disabled={move.isPending} onClick={() => move.mutate()}>Move</button>
        <FormError error={move.error} />
      </div>
    </Modal>
  )
}
