// Knowledge base sub-pages: new article, history, share link and move. Each is
// a page inside the knowledge layout (no popups), with a way back to the article.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Copy, FilePlus, FolderInput, History, Link2 } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { EditorHeader, SaveBar } from '../../components/EditorPage'
import { MarkdownView } from '../../components/MarkdownView'
import { del, get, patch, post } from '../../lib/api'
import { ago, fmtDate, fullTime } from '../../lib/format'
import type { CompanyDetail, KBPage, KBPageDetail, KBSpace, KBTemplate, KBTreeNode, KBVersion, ShareLink } from '../../lib/types'

function SubPage({ back, backLabel, icon, title, children, wide }: { back: string; backLabel: string; icon: ReactNode; title: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={`mx-auto w-full px-4 py-5 md:px-8 md:py-8 ${wide ? 'max-w-5xl' : 'max-w-2xl'}`}>
      <EditorHeader crumbs={[{ label: 'Knowledge base', to: '/kb' }, { label: backLabel, to: back }]} current={title} icon={icon} title={title} />
      {children}
    </div>
  )
}

function usePage() {
  const { id } = useParams()
  const pageId = Number(id)
  const detail = useQuery({ queryKey: ['kb-page', pageId], queryFn: () => get<KBPageDetail>(`/api/kb/pages/${pageId}`) })
  return { pageId, detail }
}

// /kb/new?space=&parent= — title, category and a starting template.
export function NewArticle() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const spaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const templates = useQuery({ queryKey: ['kb-templates'], queryFn: () => get<{ items: KBTemplate[] }>('/api/kb/templates') })
  const parentId = Number(params.get('parent')) || undefined
  const parent = useQuery({ queryKey: ['kb-page', parentId], queryFn: () => get<KBPageDetail>(`/api/kb/pages/${parentId}`), enabled: !!parentId })
  const categories = spaces.data?.items.filter((s) => s.kind === 'normal') ?? []
  // /kb/new?company=ID: a page about that company, linked to it.
  const companyId = Number(params.get('company')) || undefined
  const company = useQuery({ queryKey: ['company', companyId], queryFn: () => get<CompanyDetail>(`/api/companies/${companyId}`), enabled: !!companyId })
  const [title, setTitle] = useState('')
  const [picked, setPicked] = useState<number | null>(null)
  const [template, setTemplate] = useState(companyId ? 'company' : '')
  const companyName = company.data?.company.name
  useEffect(() => { if (companyName) setTitle((t) => t || companyName) }, [companyName])
  const space = parent.data?.space.id ?? picked ?? (Number(params.get('space')) || categories[0]?.id)
  const spaceInfo = parent.data?.space ?? spaces.data?.items.find((s) => s.id === space)
  const article = spaceInfo?.kind !== 'journal' && spaceInfo?.kind !== 'inbox'
  const create = useMutation({
    mutationFn: () => post<KBPage>('/api/kb/pages', { space_id: space, parent_id: parentId, title, template: template || undefined, company_id: companyId }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['kb-tree'] }); qc.invalidateQueries({ queryKey: ['kb-spaces'] })
      qc.invalidateQueries({ queryKey: ['kb-page'] }); qc.invalidateQueries({ queryKey: ['kb-overview'] }); qc.invalidateQueries({ queryKey: ['links'] })
      nav(`/kb/${p.id}?edit=1`, { replace: true })
    },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); if (space) create.mutate() }
  const back = parentId ? `/kb/${parentId}` : '/kb'
  const dirty = !!title.trim() || template !== '' || picked !== null
  const heading = companyId ? 'New company page' : article ? 'New article' : 'New page'
  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Knowledge base', to: '/kb' }, ...(parent.data ? [{ label: parent.data.page.title, to: back }] : [])]} current={heading}
        icon={<FilePlus size={22} />} title={heading} />
      <form id="kb-new-form" onSubmit={submit} className="space-y-5">
        <label className="block">
          <span className="mb-1 block text-sm font-medium">Title</span>
          <input className="input" autoFocus required maxLength={200} placeholder={article ? 'e.g. How to reset your password' : 'Title'} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        {companyId && (
          <p className="flex items-center gap-1.5 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-900" data-testid="for-company">
            <Building2 size={14} className="shrink-0" /><span>{company.data ? <>Linked to <Link className="font-medium underline" to={`/contacts/companies/${companyId}`}>{company.data.company.name}</Link>; it shows on the company's page.</> : company.isError ? 'That company was not found.' : 'Loading the company…'}</span>
          </p>
        )}
        {parent.data ? (
          <p className="text-sm text-zinc-600">Goes under <Link className="font-medium text-brand-700 hover:underline" to={back}>{parent.data.page.title}</Link> in {parent.data.space.name}.</p>
        ) : article && (
          <label className="block">
            <span className="mb-1 block text-sm font-medium">Category</span>
            <select className="input" value={space ?? ''} onChange={(e) => setPicked(Number(e.target.value))}>
              {categories.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}
        <fieldset>
          <legend className="mb-1 text-sm font-medium">Start from</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <TemplateCard name="Blank" description="Start empty" active={template === ''} onClick={() => setTemplate('')} />
            {templates.data?.items.filter((t) => t.group === 'help').map((t) => (
              <TemplateCard key={t.key} name={t.name} description={t.description} active={template === t.key} onClick={() => setTemplate(t.key)} />
            ))}
          </div>
          <p className="mt-4 mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">For your team</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {templates.data?.items.filter((t) => t.group !== 'help').map((t) => (
              <TemplateCard key={t.key} name={t.name} description={t.description} active={template === t.key} onClick={() => setTemplate(t.key)} />
            ))}
          </div>
        </fieldset>
        {article && !companyId && <p className="text-sm text-zinc-500">It starts as a draft. Publish it when it's ready, and it will be offered in replies.</p>}
      </form>
      <SaveBar form="kb-new-form" label={article ? 'Create draft' : 'Create'} pending={create.isPending} pendingLabel="Creating…" disabled={!space}
        dirty={dirty} isNew cancelTo={back} error={create.error} />
    </div>
  )
}

function TemplateCard({ name, description, active, onClick }: { name: string; description: string; active: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`rounded-lg border p-2.5 text-left text-sm ${active ? 'border-brand-500 bg-brand-50' : 'border-zinc-200 hover:border-zinc-300'}`}>
      <p className="font-medium">{name}</p>
      <p className="text-xs text-zinc-500">{description}</p>
    </button>
  )
}

// /kb/:id/history — versions on the left, the chosen one on the right.
export function HistoryPage() {
  const { pageId, detail } = usePage()
  const qc = useQueryClient()
  const nav = useNavigate()
  const versions = useQuery({ queryKey: ['kb-versions', pageId], queryFn: () => get<{ items: KBVersion[] }>(`/api/kb/pages/${pageId}/versions`) })
  const [sel, setSel] = useState<number | null>(null)
  const chosen = sel ?? versions.data?.items[0]?.id ?? null
  const body = useQuery({ queryKey: ['kb-version', pageId, chosen], queryFn: () => get<KBVersion>(`/api/kb/pages/${pageId}/versions/${chosen}`), enabled: !!chosen })
  const restore = useMutation({
    mutationFn: () => post(`/api/kb/pages/${pageId}/versions/${chosen}/restore`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-page', pageId] }); qc.invalidateQueries({ queryKey: ['kb-tree'] }); qc.invalidateQueries({ queryKey: ['kb-versions', pageId] })
      nav(`/kb/${pageId}`)
    },
  })
  const latest = versions.data?.items[0]?.id
  return (
    <SubPage back={`/kb/${pageId}`} backLabel={detail.data?.page.title ?? 'Back'} icon={<History size={22} />} title="History" wide>
      <div className="flex flex-col gap-4 md:flex-row">
        <ul className="flex shrink-0 gap-1 overflow-x-auto text-sm md:w-56 md:flex-col md:gap-0.5 md:border-r md:border-zinc-200 md:pr-3">
          {versions.data?.items.map((v) => (
            <li key={v.id} className="shrink-0">
              <button onClick={() => setSel(v.id)} className={`w-full rounded px-2 py-1.5 text-left ${chosen === v.id ? 'bg-zinc-200/70' : 'hover:bg-zinc-100'}`}>
                <span className="block whitespace-nowrap">{fullTime(v.updated_at)}</span>
                <span className="text-xs text-zinc-500">v{v.version}{v.id === latest ? ' · current' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0 flex-1">
          {body.data && (
            <>
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="font-semibold">{body.data.title}</h2>
                {chosen !== latest && <button className="btn-primary py-1" disabled={restore.isPending} onClick={() => restore.mutate()}>Restore this version</button>}
              </div>
              <MarkdownView source={body.data.body ?? ''} />
            </>
          )}
          <FormError error={restore.error} />
        </div>
      </div>
    </SubPage>
  )
}

// /kb/:id/share — read-only links with an expiry.
export function SharePage() {
  const { pageId, detail } = usePage()
  const qc = useQueryClient()
  const shares = useQuery({ queryKey: ['kb-shares', pageId], queryFn: () => get<{ items: ShareLink[] }>(`/api/kb/pages/${pageId}/shares`) })
  const [days, setDays] = useState(7)
  const [fresh, setFresh] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const create = useMutation({
    mutationFn: () => post<ShareLink>(`/api/kb/pages/${pageId}/shares`, { days }),
    onSuccess: (l) => { setFresh(l.url ?? null); setCopied(false); qc.invalidateQueries({ queryKey: ['kb-shares', pageId] }) },
  })
  const revoke = useMutation({ mutationFn: (id: number) => del(`/api/kb/shares/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['kb-shares', pageId] }) })
  const now = Date.now()
  return (
    <SubPage back={`/kb/${pageId}`} backLabel={detail.data?.page.title ?? 'Back'} icon={<Link2 size={22} />} title="Share link">
      <p className="text-sm text-zinc-500">Anyone with the link can read this page, but not edit it or see other pages. Links to your other pages show as plain text.</p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <select className="input w-auto" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Expiry">
          {[1, 7, 30, 90].map((d) => <option key={d} value={d}>Expires in {d} day{d > 1 ? 's' : ''}</option>)}
        </select>
        <button className="btn-primary" disabled={create.isPending} onClick={() => create.mutate()}>Create link</button>
      </div>
      {fresh && (
        <div className="mt-3 rounded-lg bg-emerald-50 p-3 text-sm">
          <p className="mb-1 text-xs text-emerald-800">Copy it now. It will not be shown again.</p>
          <div className="flex gap-2">
            <input className="input font-mono text-xs" readOnly value={fresh} onFocus={(e) => e.target.select()} />
            <button className="btn-ghost" onClick={() => { navigator.clipboard.writeText(fresh); setCopied(true) }}><Copy size={14} />{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </div>
      )}
      <FormError error={create.error || revoke.error} />
      {(shares.data?.items.length ?? 0) > 0 && (
        <>
          <h2 className="mt-8 mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Links</h2>
          <ul className="divide-y divide-zinc-100 text-sm">
            {shares.data!.items.map((s) => {
              const dead = !!s.revoked_at || new Date(s.expires_at).getTime() < now
              return (
                <li key={s.id} className={`flex items-center gap-2 py-2 ${dead ? 'text-zinc-400' : ''}`}>
                  <span className="flex-1">
                    Created {ago(s.created_at)} · {s.revoked_at ? 'revoked' : dead ? 'expired' : `expires ${fmtDate(s.expires_at)}`}
                    <span className="block text-xs text-zinc-500">{s.views} view{s.views === 1 ? '' : 's'}{s.last_viewed_at && `, last ${ago(s.last_viewed_at)}`}</span>
                  </span>
                  {!dead && <button className="btn-ghost py-1 text-red-600" onClick={() => revoke.mutate(s.id)}>Revoke</button>}
                </li>
              )
            })}
          </ul>
        </>
      )}
    </SubPage>
  )
}

// /kb/:id/move — another category, or under another article.
export function MovePage() {
  const { pageId, detail } = usePage()
  const qc = useQueryClient()
  const nav = useNavigate()
  const spaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const page = detail.data?.page
  const [picked, setPicked] = useState<number | null>(null)
  const [parent, setParent] = useState<number | null>(null)
  const space = picked ?? page?.space_id ?? 0
  const under = parent ?? (picked === null ? page?.parent_id ?? 0 : 0)
  const tree = useQuery({ queryKey: ['kb-tree', space], queryFn: () => get<{ items: KBTreeNode[] }>(`/api/kb/spaces/${space}/tree`), enabled: !!space })
  const target = spaces.data?.items.find((s) => s.id === space)
  const move = useMutation({
    mutationFn: () => patch(`/api/kb/pages/${pageId}`,
      space !== page!.space_id ? { space_id: space, ...(under ? { parent_id: under } : {}) } : { parent_id: under }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['kb-page', pageId] }); qc.invalidateQueries({ queryKey: ['kb-tree'] })
      qc.invalidateQueries({ queryKey: ['kb-spaces'] }); qc.invalidateQueries({ queryKey: ['kb-overview'] })
      nav(`/kb/${pageId}`)
    },
  })
  const dirty = !!page && (space !== page.space_id || under !== (page.parent_id ?? 0))
  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Knowledge base', to: '/kb' }, { label: page?.title ?? 'Article', to: `/kb/${pageId}` }]} current="Move"
        icon={<FolderInput size={22} />} title="Move" />
      {page && (
        <div className="space-y-4">
          <label className="block">
            <span className="mb-1 block text-sm font-medium">Category</span>
            <select className="input" value={space} onChange={(e) => { setPicked(Number(e.target.value)); setParent(0) }}>
              {spaces.data?.items.filter((s) => s.kind !== 'journal').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium">Place it</span>
            <select className="input" value={under} onChange={(e) => setParent(Number(e.target.value))}>
              <option value={0}>At the top of the category</option>
              {tree.data?.items.filter((n) => n.id !== page.id).map((n) => <option key={n.id} value={n.id}>Under: {n.title}</option>)}
            </select>
          </label>
          {target && target.kind !== 'normal' && page.published_at && <p className="text-sm text-amber-700">{target.name} is not part of the knowledge base, so the article will be unpublished.</p>}
        </div>
      )}
      <SaveBar onSave={() => move.mutate()} label="Move" pending={move.isPending} pendingLabel="Moving…" disabled={!page}
        dirty={dirty} cancelTo={`/kb/${pageId}`} error={move.error} />
    </div>
  )
}
