import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClearButton, Empty } from '../../components/Empty'
import { ConfirmButton } from '../../components/ConfirmButton'
import { FileUp, PenTool, Plus, Search, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, post } from '../../lib/api'
import { ago, dataURLToBlob } from '../../lib/format'
import type { Drawing } from '../../lib/types'
import { Page } from '../Page'
import { redrawThumb } from './thumb'


export function CanvasList() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const list = useQuery({ queryKey: ['drawings', q], queryFn: () => get<{ items: Drawing[] }>(`/api/drawings?q=${encodeURIComponent(q)}`) })
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [mode, setMode] = useState<'sketch' | 'clean'>('clean')
  const fileRef = useRef<HTMLInputElement>(null)
  const create = useMutation({
    mutationFn: () => post<Drawing>('/api/drawings', { title: title || 'Untitled drawing', mode }),
    onSuccess: (d) => { qc.invalidateQueries({ queryKey: ['drawings'] }); nav(`/canvas/${d.id}`) },
  })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/drawings/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['drawings'] }) })

  // Import .drawio / .xml (draw.io) or .excalidraw into a new drawing.
  const importFile = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 20 << 20) throw new Error('File is larger than 20 MB.')
      const text = await file.text()
      const base = file.name.replace(/\.(drawio|xml|excalidraw|json)$/i, '') || 'Imported drawing'
      const { convertToExcalidrawElements, FONT_FAMILY } = await import('@excalidraw/excalidraw')
      if (/\.excalidraw$|\.json$/i.test(file.name) || text.trimStart().startsWith('{')) {
        const data = JSON.parse(text)
        if (!Array.isArray(data.elements)) throw new Error('Not an Excalidraw file.')
        const d = await post<Drawing>('/api/drawings', { title: base, mode: 'sketch', scene: { elements: data.elements, appState: data.appState ?? {} } })
        for (const f of Object.values<Record<string, string>>(data.files ?? {})) {
          if (!f.dataURL?.startsWith('data:')) continue
          await fetch(`/api/drawings/${d.id}/files/${encodeURIComponent(f.id)}`, {
            method: 'PUT', body: dataURLToBlob(f.dataURL), credentials: 'same-origin', headers: { 'Content-Type': f.mimeType, 'X-Workdesk': '1' },
          })
        }
        return d
      }
      const { parseDrawio, cleanStyle } = await import('./drawio')
      const pages = parseDrawio(text)
      const scenes = pages.map((p) => ({ name: p.name, elements: convertToExcalidrawElements(cleanStyle(p.elements, FONT_FAMILY.Nunito) as never, { regenerateIds: false }) }))
      const d = await post<Drawing>('/api/drawings', { title: base, mode: 'clean', scene: { elements: scenes[0].elements, appState: {} } })
      const first = (await get<Drawing>(`/api/drawings/${d.id}`)).pages![0]
      if (scenes[0].name !== 'Page 1') await fetch(`/api/drawing-pages/${first.id}`, { method: 'PATCH', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Workdesk': '1' }, body: JSON.stringify({ name: scenes[0].name.slice(0, 60) }) })
      for (const s of scenes.slice(1)) await post(`/api/drawings/${d.id}/pages`, { name: s.name.slice(0, 60), scene: { elements: s.elements, appState: {} } })
      return d
    },
    onSuccess: (d) => { qc.invalidateQueries({ queryKey: ['drawings'] }); nav(`/canvas/${d.id}`) },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate() }
  const fresh = useThumbRepair(list.data?.items)
  const none = list.data?.items.length === 0

  return (
    <Page title="Canvas" actions={
      <div className="flex gap-2">
        <input ref={fileRef} type="file" accept=".drawio,.xml,.excalidraw,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile.mutate(f); e.target.value = '' }} />
        <button className="btn-ghost" onClick={() => fileRef.current?.click()} disabled={importFile.isPending}><FileUp size={14} />{importFile.isPending ? 'Importing…' : <><span className="sm:hidden">Import</span><span className="hidden sm:inline">Import .drawio / .excalidraw</span></>}</button>
        <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={14} /><span className="whitespace-nowrap">New drawing</span></button>
      </div>
    }>
      <FormError error={importFile.error} />
      {creating && (
        <form onSubmit={submit} className="card mb-6 flex flex-wrap items-center gap-2 p-4">
          <input className="input flex-1" autoFocus placeholder="Title, e.g. Production architecture" value={title} onChange={(e) => setTitle(e.target.value)} />
          <div className="flex rounded-md border border-zinc-200 p-0.5">
            {(['clean', 'sketch'] as const).map((m) => (
              <button type="button" key={m} onClick={() => setMode(m)} className={`rounded px-3 py-1.5 text-sm capitalize ${mode === m ? 'bg-zinc-200 font-medium' : 'text-zinc-500'}`}>{m}</button>
            ))}
          </div>
          <button className="btn-primary" disabled={create.isPending}>Create</button>
          <button type="button" className="btn-ghost" onClick={() => setCreating(false)}>Cancel</button>
          <FormError error={create.error} />
        </form>
      )}
      <div className="relative mb-4 max-w-sm">
        <Search size={14} className="absolute left-2.5 top-2.5 text-zinc-400" />
        <input className="input pl-8" placeholder="Search titles and text in drawings" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {none && !creating && (q.trim()
        ? <Empty icon={Search} title={`No drawings match “${q.trim()}”`} action={<ClearButton onClick={() => setQ('')} />}>Titles and the text inside drawings are searched.</Empty>
        : <Empty icon={PenTool} title="No drawings yet">Sketch ideas or draw clean architecture diagrams with shapes, auto-layout and draw.io import.</Empty>)}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {list.data?.items.map((d) => (
          <div key={d.id} className="card group overflow-hidden">
            <Link to={`/canvas/${d.id}`} className="block aspect-[2/1] border-b border-zinc-100 bg-white sm:aspect-[16/10]" aria-label={`Open ${d.title}`}>
              <Thumb d={d} fresh={fresh[d.id]} />
            </Link>
            <div className="flex items-center gap-2 px-3 py-2">
              <Link to={`/canvas/${d.id}`} className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{d.title}</p>
                <p className="text-xs text-zinc-500">{d.page_count} page{d.page_count > 1 ? 's' : ''} · {d.mode} · {ago(d.updated_at)}</p>
              </Link>
              <ConfirmButton className="text-zinc-400 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100" ariaLabel={`Delete ${d.title}`}
                onConfirm={() => remove.mutate(d.id)} confirmLabel="Delete with all pages?"><Trash2 size={14} /></ConfirmButton>
            </div>
          </div>
        ))}
      </div>
    </Page>
  )
}

// The picture on a card. A stale one is shown until its redraw lands; one
// still being drawn for the first time shows a placeholder, not a blank.
function Thumb({ d, fresh }: { d: Drawing; fresh?: string }) {
  if (d.empty) return <div className="flex h-full flex-col items-center justify-center gap-1 bg-zinc-50 text-zinc-400"><PenTool size={24} className="text-zinc-300" /><span className="text-xs">Empty drawing</span></div>
  const src = fresh ?? (d.has_thumb ? `/api/drawings/${d.id}/thumbnail?v=${encodeURIComponent(d.updated_at)}` : '')
  if (!src) return <div className="h-full animate-pulse bg-zinc-100" aria-label="Drawing the preview" role="img" />
  return <img src={src} alt="" className="h-full w-full object-contain p-2" loading="lazy" data-thumb={fresh ? 'fresh' : d.thumb_stale ? 'stale' : 'saved'} />
}

// Redraws missing or stale pictures one at a time (Excalidraw loads only if
// one is needed), shows each as it lands and stores it for next time. Each
// drawing is tried once per visit, so a failure cannot loop.
function useThumbRepair(items: Drawing[] | undefined): Record<number, string> {
  const [fresh, setFresh] = useState<Record<number, string>>({})
  const urls = useRef<string[]>([])
  const tried = useRef(new Set<string>()) // "id@updated_at"
  const busy = useRef(false)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (busy.current || !items) return
    const key = (d: Drawing) => `${d.id}@${d.updated_at}`
    const next = items.find((d) => d.thumb_stale && !tried.current.has(key(d)))
    if (!next) return
    tried.current.add(key(next))
    busy.current = true
    redrawThumb(next.id, next.first_page_id)
      .then((blob) => {
        const url = URL.createObjectURL(blob)
        urls.current.push(url)
        setFresh((f) => ({ ...f, [next.id]: url }))
      })
      .catch(() => { /* keep the old picture or the placeholder */ })
      .finally(() => { busy.current = false; setTick((t) => t + 1) })
  }, [items, tick])
  useEffect(() => () => urls.current.forEach((u) => URL.revokeObjectURL(u)), [])
  return fresh
}
