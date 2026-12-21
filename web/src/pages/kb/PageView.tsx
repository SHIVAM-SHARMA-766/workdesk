import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftRight, Check, Eye, EyeOff, Globe, ImageOff, X, FolderInput, History, Link2, MoreHorizontal, Pencil, Send, Trash2 } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { MarkdownView } from '../../components/MarkdownView'
import { ApiError, del, get, patch, uploadRaw } from '../../lib/api'
import { prepareImage } from '../../lib/images'
import { ago } from '../../lib/format'
import { toggleTask } from '../../lib/markdown'
import type { KBPage, KBPageDetail } from '../../lib/types'
import { useAccess } from '../../lib/access'
import { usePublicArticle } from './PublicPage'

const Editor = lazy(() => import('./Editor'))

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error'

export function PageView() {
  const { id } = useParams()
  const { allows } = useAccess()
  const pageId = Number(id)
  const [params, setParams] = useSearchParams()
  const editing = params.get('edit') === '1'
  const qc = useQueryClient()
  const nav = useNavigate()
  const detail = useQuery({ queryKey: ['kb-page', pageId], queryFn: () => get<KBPageDetail>(`/api/kb/pages/${pageId}`) })

  // Draft state lives here so view <-> edit switches never lose text.
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [state, setStateRaw] = useState<SaveState>('idle')
  // The ref is read inside async save logic, so it must update synchronously
  // (a ref synced on render lagged behind and caused a 409 retry storm).
  const stateRef = useRef<SaveState>('idle')
  const setState = useCallback((s: SaveState) => { stateRef.current = s; setStateRaw(s) }, [])
  const [error, setError] = useState<unknown>(null)
  // Desktop: editor + preview side by side. Phone: one at a time (split = show preview).
  const [split, setSplit] = useState(() => window.matchMedia('(min-width: 768px)').matches)
  const [menu, setMenu] = useState(false)
  const [delArmed, setDelArmed] = useState(false)
  // Pasted / dropped images go to this page's assets; failures are listed above the editor.
  const [uploadErrors, setUploadErrors] = useState<string[]>([])
  const uploadImage = useCallback(async (file: File) => {
    const p = await prepareImage(file)
    return uploadRaw<{ url: string; name: string }>(`/api/kb/pages/${pageId}/assets`, p.blob, p.name)
  }, [pageId])
  const onUploadError = useCallback((m: string) => setUploadErrors((list) => [...list.slice(-2), m]), [])
  const version = useRef(0)
  const saving = useRef<Promise<void> | null>(null)
  const pending = useRef<{ title: string; body: string } | null>(null)
  const loadedFor = useRef<number | null>(null)

  // Load the server copy once per page (not on every refetch, which would clobber typing).
  useEffect(() => {
    const p = detail.data?.page
    if (!p || loadedFor.current === p.id) return
    loadedFor.current = p.id
    setTitle(p.title)
    setBody(p.body)
    version.current = p.version
    setState('idle')
  }, [detail.data])

  const refreshSide = useCallback(() => {
    qc.invalidateQueries({ queryKey: ['kb-tree'] })
    qc.invalidateQueries({ queryKey: ['kb-spaces'] })
    qc.invalidateQueries({ queryKey: ['kb-overview'] })
  }, [qc])

  const flush = useCallback(async (): Promise<void> => {
    if (saving.current) { await saving.current; return flush() }
    const next = pending.current
    if (!next) return
    pending.current = null
    setState('saving')
    saving.current = (async () => {
      try {
        const p = await patch<KBPage>(`/api/kb/pages/${pageId}`, { title: next.title, body: next.body, version: version.current })
        version.current = p.version
        setState(pending.current ? 'dirty' : 'saved')
        setError(null)
        // Refetch so missing links, backlinks and mentions reflect what was just saved
        // (the draft is not reloaded: loadedFor guards it).
        qc.invalidateQueries({ queryKey: ['kb-page', pageId] })
        qc.invalidateQueries({ queryKey: ['links', 'page', pageId] })
        if (next.title !== detail.data?.page.title) refreshSide()
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          setState(e.code === 'conflict' ? 'conflict' : 'error')
          pending.current = pending.current ?? next
        } else {
          setState('error')
          pending.current = pending.current ?? next
        }
        setError(e)
      } finally {
        saving.current = null
      }
    })()
    await saving.current
    // Only continue with newer edits after a success; errors wait for the user.
    if (pending.current && stateRef.current === 'dirty') return flush()
  }, [pageId, qc, refreshSide, detail.data?.page.title, setState])

  // Debounced autosave.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const schedule = (t: string, b: string, delay = 1200) => {
    pending.current = { title: t, body: b }
    if (stateRef.current !== 'conflict') setState('dirty')
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { if (stateRef.current !== 'conflict') flush() }, delay)
  }

  // Warn before leaving with unsaved edits; save when switching pages.
  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent) => { if (pending.current || saving.current) e.preventDefault() }
    window.addEventListener('beforeunload', onBefore)
    return () => { window.removeEventListener('beforeunload', onBefore); clearTimeout(timer.current); if (pending.current) flush() }
  }, [flush])

  const keepMine = async () => {
    const fresh = await get<KBPageDetail>(`/api/kb/pages/${pageId}`)
    version.current = fresh.page.version
    setState('dirty')
    pending.current = { title, body }
    flush()
  }
  const loadLatest = async () => {
    try { await navigator.clipboard.writeText(body) } catch { /* clipboard may be unavailable */ }
    loadedFor.current = null
    pending.current = null
    await qc.invalidateQueries({ queryKey: ['kb-page', pageId] })
  }

  const setEditing = (on: boolean) => {
    if (!on) flush()
    const next = new URLSearchParams(params)
    on ? next.set('edit', '1') : next.delete('edit')
    setParams(next, { replace: true })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, .cm-editor, select') || e.metaKey || e.ctrlKey || e.altKey) {
        if (e.key === 'Escape' && editing && (e.target as HTMLElement).closest('.cm-editor')) setEditing(false)
        return
      }
      if (e.key === 'e' && !editing) { e.preventDefault(); setEditing(true) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const publish = useMutation({
    mutationFn: async (on: boolean) => { await flush(); return patch<KBPage>(`/api/kb/pages/${pageId}`, { published: on }) },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['kb-page', pageId] }); refreshSide() },
  })

  const { publish: updatePublic } = usePublicArticle(pageId)

  const remove = useMutation({
    mutationFn: () => del<{ deleted: number }>(`/api/kb/pages/${pageId}`),
    onSuccess: () => { pending.current = null; refreshSide(); nav(detail.data?.path.length ? `/kb/${detail.data.path.at(-1)!.id}` : '/kb') },
  })

  if (detail.isError) return <div className="p-8"><FormError error={detail.error} /></div>
  if (!detail.data) return <p className="p-8 text-sm text-zinc-500">Loading…</p>
  const d = detail.data
  const isDaily = !!d.page.daily_date
  // Pages in knowledge categories are articles with a draft/published state;
  // journal entries and clips are plain pages.
  const isArticle = d.space.kind === 'normal'
  const noun = isArticle ? 'article' : 'page'
  const draft = isArticle && !d.page.published_at

  const status = { idle: '', dirty: 'Unsaved…', saving: 'Saving…', saved: 'Saved', conflict: 'Conflict', error: 'Not saved' }[state]

  return (
    <div className={`flex flex-col ${editing ? 'h-full' : 'min-h-full'}`}>
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-zinc-200 bg-zinc-50/90 px-3 py-2 text-sm backdrop-blur md:px-6">
        <nav className="flex min-w-0 flex-1 items-center gap-1 truncate text-zinc-500">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: d.space.color }} />
          <Link to={isArticle ? `/kb/c/${d.space.id}` : '/kb'} className="hover:underline">{d.space.name}</Link>
          {d.path.map((p) => <span key={p.id} className="truncate"> / <Link to={`/kb/${p.id}`} className="hover:underline">{p.title}</Link></span>)}
        </nav>
        {isArticle && <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${draft ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'}`}>{draft ? 'Draft' : 'Published'}</span>}
        {d.public && <Link to={`/kb/${pageId}/public`} className="flex shrink-0 items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-800 hover:bg-sky-200" title="On the public help centre"><Globe size={11} />Public</Link>}
        <span className={`text-xs ${state === 'error' || state === 'conflict' ? 'text-red-600' : 'text-zinc-400'}`}>{status}</span>
        {editing && <button className="btn-ghost py-1" onClick={() => setSplit((v) => !v)} title="Toggle preview"><ArrowLeftRight size={14} /><span className="hidden md:inline">{split ? 'Hide preview' : 'Preview'}</span><span className="md:hidden">{split ? 'Edit' : 'Preview'}</span></button>}
        {editing
          ? <button className={`${draft ? 'btn-ghost' : 'btn-primary'} py-1`} onClick={() => setEditing(false)}><Check size={14} />Done</button>
          : <button className="btn-ghost py-1" onClick={() => setEditing(true)} title="Edit (e)"><Pencil size={14} />Edit</button>}
        {draft && <button className="btn-primary py-1" disabled={publish.isPending} onClick={() => publish.mutate(true)}><Send size={14} />Publish</button>}
        <div className="relative">
          <button className="btn-ghost p-1.5" onClick={() => setMenu((v) => !v)} aria-label="More"><MoreHorizontal size={16} /></button>
          {menu && (
            <div className="card absolute right-0 top-9 z-20 w-44 p-1 shadow-lg" onMouseLeave={() => setMenu(false)}>
              {[
                ...(isArticle && !draft ? [{ label: d.public ? 'Unpublish (also public)' : 'Unpublish', icon: EyeOff, fn: () => publish.mutate(false) }] : []),
                { label: 'History', icon: History, fn: () => nav(`/kb/${pageId}/history`) },
                ...(isArticle && (allows('publish') || d.public) ? [{ label: 'Public page', icon: Globe, fn: () => nav(`/kb/${pageId}/public`) }] : []),
                ...(allows('publish') ? [{ label: 'Share link', icon: Link2, fn: () => nav(`/kb/${pageId}/share`) }] : []),
                ...(!isDaily ? [{ label: 'Move', icon: FolderInput, fn: () => nav(`/kb/${pageId}/move`) }] : []),
              ].map((m) => (
                <button key={m.label} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100" onClick={() => { setMenu(false); m.fn() }}>
                  <m.icon size={14} />{m.label}
                </button>
              ))}
              {allows('delete_articles') && <button className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${delArmed ? 'bg-red-600 text-white' : 'text-red-600 hover:bg-zinc-100'}`}
                onClick={() => { if (delArmed) { setMenu(false); setDelArmed(false); remove.mutate() } else setDelArmed(true) }} onBlur={() => setDelArmed(false)}>
                <Trash2 size={14} />{delArmed ? (d.children.length ? `Delete it and the ${d.children.length + ' ' + noun}${d.children.length === 1 ? '' : 's'} under it?` : 'Click again to delete') : 'Delete'}
              </button>}
            </div>
          )}
        </div>
      </div>

      {state === 'conflict' && (
        <div className="flex flex-wrap items-center gap-3 bg-amber-50 px-6 py-2 text-sm text-amber-900">
          This page was changed in another tab or device.
          <button className="underline" onClick={loadLatest}>Load latest (your text is copied to the clipboard)</button>
          <button className="underline" onClick={keepMine}>Keep mine (overwrite)</button>
        </div>
      )}
      {state === 'error' && <div className="px-6 pt-2"><FormError error={error} /></div>}
      {publish.error && <div className="px-6 pt-2"><FormError error={publish.error} /></div>}
      {d.public?.stale && !editing && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900 md:px-6" data-testid="public-stale">
          Readers outside still see the earlier version of this article.
          {allows('publish') && <button className="font-medium underline disabled:opacity-50" disabled={updatePublic.isPending || state === 'dirty' || state === 'saving'} onClick={() => updatePublic.mutate(d.page.version)}>{updatePublic.isPending ? 'Updating…' : 'Update public page'}</button>}
        </div>
      )}
      {updatePublic.error && <div className="px-6 pt-2"><FormError error={updatePublic.error} /></div>}
      {draft && !editing && (
        <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900 md:px-6">
          Draft. Your team can read it here, but it isn't offered in replies until you publish it.
        </p>
      )}
      {editing && uploadErrors.length > 0 && (
        <div role="alert" className="flex items-start gap-2 bg-red-50 px-4 py-2 text-sm text-red-800 md:px-6">
          <ImageOff size={15} className="mt-0.5 shrink-0" />
          <ul className="min-w-0 flex-1">{uploadErrors.map((m, i) => <li key={i} className="truncate">{m}</li>)}</ul>
          <button className="rounded p-0.5 hover:bg-red-100" aria-label="Dismiss" onClick={() => setUploadErrors([])}><X size={14} /></button>
        </div>
      )}

      {editing ? (
        <div className="flex min-h-0 flex-1">
          <div className={`min-w-0 flex-col ${split ? 'hidden border-r border-zinc-200 md:flex md:w-1/2' : 'flex flex-1'}`}>
            <input className="border-b border-zinc-200 bg-transparent px-4 py-3 text-xl font-semibold outline-none md:px-6 md:text-2xl" value={title}
              disabled={isDaily} aria-label="Title" maxLength={200}
              onChange={(e) => { setTitle(e.target.value); if (e.target.value.trim()) schedule(e.target.value, body) }} />
            <div className="min-h-0 flex-1">
              <Suspense fallback={<p className="p-6 text-sm text-zinc-500">Loading editor…</p>}>
                <Editor value={body} autoFocus onChange={(v) => { setBody(v); schedule(title, v) }} onUpload={uploadImage} onUploadError={onUploadError} />
              </Suspense>
            </div>
          </div>
          {split && (
            <div className="min-w-0 flex-1 overflow-y-auto px-4 py-4 md:px-8 md:py-6">
              <p className="mb-4 flex items-center gap-1.5 text-xs uppercase tracking-wide text-zinc-400"><Eye size={12} />Preview</p>
              <MarkdownView source={body} missing={d.missing} />
            </div>
          )}
        </div>
      ) : (
        <article className="mx-auto w-full max-w-3xl px-4 py-5 md:px-8 md:py-8">
          {!body.trimStart().startsWith('# ') && <h1 className="mb-6 text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>}
          {d.page.source_url && <p className="mb-4 truncate text-sm"><a className="text-brand-600 hover:underline" href={d.page.source_url} target="_blank" rel="noopener noreferrer">{d.page.source_url}</a></p>}
          {body.trim()
            ? <MarkdownView source={body} missing={d.missing} onToggleTask={(i) => { const b = toggleTask(body, i); setBody(b); schedule(title, b, 300) }} />
            : <button className="text-sm text-zinc-400 hover:text-zinc-600" onClick={() => setEditing(true)}>Empty {noun}. Press <kbd>e</kbd> or click to write.</button>}

          {d.children.length > 0 && (
            <section className="mt-10">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">{isArticle ? 'Articles in this section' : 'Subpages'}</h3>
              <ul className="grid gap-1 sm:grid-cols-2">
                {d.children.map((c) => <li key={c.id}><Link className="text-sm text-brand-600 hover:underline" to={`/kb/${c.id}`}>{c.title}</Link></li>)}
              </ul>
            </section>
          )}
          <section className="mt-10 grid gap-6 border-t border-zinc-200 pt-6 text-sm sm:grid-cols-2">
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Linked from</h3>
              {d.backlinks.length === 0 ? <p className="text-zinc-400">Nothing links here yet.</p> : (
                <ul className="space-y-1">{d.backlinks.map((b) => <li key={b.id}><Link className="text-brand-600 hover:underline" to={`/kb/${b.id}`}>{b.title}</Link></li>)}</ul>
              )}
              {d.missing.length > 0 && (
                <p className="mt-3 text-xs text-zinc-500">Links to pages that don't exist yet: {d.missing.map((m, i) => <span key={m}>{i ? ', ' : ''}<Link className="text-red-600 hover:underline" to={`/kb/w/${encodeURIComponent(m)}`}>{m}</Link></span>)}</p>
              )}
            </div>
            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Tickets &amp; tasks</h3>
              <LinkedItems type="page" id={pageId} />
            </div>
          </section>
          <p className="mt-8 text-xs text-zinc-400">Updated {ago(d.page.updated_at)}{d.page.published_at && ` · published ${ago(d.page.published_at)}`} · v{d.page.version}</p>
        </article>
      )}

      <FormError error={remove.error} />
    </div>
  )
}
