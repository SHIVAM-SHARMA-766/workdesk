/* eslint-disable @typescript-eslint/no-explicit-any -- Excalidraw element objects are loosely typed here on purpose */
import '@excalidraw/excalidraw/index.css'
import {
  CaptureUpdateAction, convertToExcalidrawElements, Excalidraw, exportToBlob, exportToSvg, FONT_FAMILY, getSceneVersion,
  MainMenu, newElementWith, serializeAsJSON,
} from '@excalidraw/excalidraw'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowLeft, ArrowRight, Download, History, LayoutGrid, Plus, Shapes, SlidersHorizontal, Sparkles, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ApiError, del, get, patch, post } from '../../lib/api'
import { dataURLToBlob, fullTime } from '../../lib/format'
import type { Drawing, DrawingPage, DrawingVersion } from '../../lib/types'
import { shortcut } from '../../lib/keys'
import { Popover } from '../tickets/shared'
import { toDrawio, type Skeleton } from './drawio'
import { autoLayout } from './layout'
import { loadFiles, putThumb, renderThumb as drawThumb } from './thumb'
import { iconDataURL, LIBRARY, type ShapeDef } from './shapes'

type API = any
type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'conflict' | 'error'

const MODE_STYLE = {
  sketch: { currentItemRoughness: 1, currentItemFontFamily: FONT_FAMILY.Excalifont, currentItemRoundness: 'round', currentItemStrokeWidth: 2 },
  clean: { currentItemRoughness: 0, currentItemFontFamily: FONT_FAMILY.Nunito, currentItemRoundness: 'sharp', currentItemStrokeWidth: 1 },
} as const

const download = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
const safeName = (s: string) => s.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'drawing'

export default function CanvasEditor() {
  const { id } = useParams()
  const drawingId = Number(id)
  const [params, setParams] = useSearchParams()
  const qc = useQueryClient()
  const drawing = useQuery({ queryKey: ['drawing', drawingId], queryFn: () => get<Drawing>(`/api/drawings/${drawingId}`) })
  const pageId = Number(params.get('page')) || drawing.data?.pages?.[0]?.id || 0
  const page = useQuery({ queryKey: ['drawing-page', pageId], queryFn: () => get<DrawingPage>(`/api/drawing-pages/${pageId}`), enabled: !!pageId, staleTime: Infinity, gcTime: 0 })

  // Images are drawing-wide; load them once and hand them to every page.
  const files = useQuery({ queryKey: ['drawing-files', drawingId], staleTime: Infinity, queryFn: () => loadFiles(drawingId) })

  const apiRef = useRef<API>(null)
  const version = useRef(0)
  const savedSceneVersion = useRef(-1)
  const uploaded = useRef<Set<string>>(new Set())
  // Files that failed to upload are not retried on every change (that froze the page).
  const failed = useRef<Set<string>>(new Set())
  const [state, setStateRaw] = useState<SaveState>('idle')
  const stateRef = useRef<SaveState>('idle')
  const setState = useCallback((s: SaveState) => { stateRef.current = s; setStateRaw(s) }, [])
  const [saveError, setSaveError] = useState<unknown>(null)
  const [panel, setPanel] = useState<'shapes' | 'props' | 'history' | null>(null)
  const [menu, setMenu] = useState<'mermaid' | null>(null)
  const [selection, setSelection] = useState<any[]>([])
  const [renaming, setRenaming] = useState<number | null>(null)
  const [delArmed, setDelArmed] = useState<number | null>(null)
  const [restyle, setRestyle] = useState<'sketch' | 'clean' | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const saving = useRef<Promise<void> | null>(null)
  const lastThumb = useRef(0)
  const mode = drawing.data?.mode ?? 'sketch'

  useEffect(() => {
    if (page.data) { version.current = page.data.version; savedSceneVersion.current = -1; setState('idle') }
  }, [page.data, setState])
  useEffect(() => { for (const f of files.data ?? []) uploaded.current.add(f.id) }, [files.data])

  const isFirstPage = drawing.data?.pages?.[0]?.id === pageId

  // Thumbnails are throttled to one per 30s, but trailing: the last change always
  // gets drawn (it used to be dropped, leaving a half-built picture in the list).
  const thumbTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const thumbApi = useRef<API | null>(null)
  const thumbPage = useRef(0)
  const thumbVersion = useRef(0)
  const renderThumb = useCallback(async () => {
    clearTimeout(thumbTimer.current)
    thumbTimer.current = undefined
    const api = thumbApi.current
    thumbApi.current = null
    if (!api) return
    lastThumb.current = Date.now()
    const elements = api.getSceneElements()
    // An empty first page has no picture: the list says "Empty drawing".
    if (!elements.length) return
    // The saved version (taken when queued) this picture is at least as new
    // as. If the scene moved on since, the list sees the mismatch and redraws.
    const ver = thumbVersion.current
    try {
      const blob = await drawThumb(elements, api.getAppState(), api.getFiles())
      await putThumb(drawingId, thumbPage.current, ver, blob)
      qc.invalidateQueries({ queryKey: ['drawings'] })
    } catch { /* thumbnails are best effort; the list redraws stale ones */ }
  }, [drawingId, qc])
  // Only the first page is the drawing's picture. The API is captured now, so a
  // render that fires after switching pages still draws the right scene.
  const uploadThumb = useCallback(() => {
    if (!isFirstPage || !apiRef.current) return
    thumbApi.current = apiRef.current
    thumbPage.current = pageId
    thumbVersion.current = version.current
    if (thumbTimer.current) return
    const wait = 30_000 - (Date.now() - lastThumb.current)
    if (wait <= 0) { renderThumb(); return }
    thumbTimer.current = setTimeout(renderThumb, wait)
  }, [isFirstPage, pageId, renderThumb])
  // Leaving the page draws the pending thumbnail now instead of losing it.
  useEffect(() => () => { if (thumbTimer.current) renderThumb() }, [pageId]) // eslint-disable-line react-hooks/exhaustive-deps
  // A missing or stale picture (made before thumbnails existed, or the upload failed) is redrawn on open.
  useEffect(() => {
    if (!drawing.data || !drawing.data.thumb_stale || !isFirstPage || !page.data?.scene.elements.length) return
    const t = setTimeout(() => { lastThumb.current = 0; uploadThumb() }, 2000)
    return () => clearTimeout(t)
  }, [drawing.data, isFirstPage, page.data, uploadThumb])

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) { await saving.current; return save() }
    const api = apiRef.current
    if (!api || !pageId) return
    const elements = api.getSceneElements()
    const sv = getSceneVersion(elements)
    if (sv === savedSceneVersion.current) { if (stateRef.current === 'dirty') setState('saved'); return }
    const app = api.getAppState()
    setState('saving')
    saving.current = (async () => {
      try {
        const m = await patch<{ version: number }>(`/api/drawing-pages/${pageId}`, {
          version: version.current,
          scene: { elements, appState: { viewBackgroundColor: app.viewBackgroundColor, gridSize: app.gridSize, gridModeEnabled: app.gridModeEnabled } },
        })
        version.current = m.version
        savedSceneVersion.current = sv
        setState(getSceneVersion(api.getSceneElements()) === sv ? 'saved' : 'dirty')
        setSaveError(null)
        uploadThumb()
      } catch (e) {
        setState(e instanceof ApiError && e.status === 409 ? 'conflict' : 'error')
        setSaveError(e)
      } finally {
        saving.current = null
      }
    })()
    await saving.current
    if (stateRef.current === 'dirty') schedule()
  }, [pageId, setState, uploadThumb]) // eslint-disable-line react-hooks/exhaustive-deps

  const schedule = useCallback((delay = 1500) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => { if (stateRef.current !== 'conflict') save() }, delay)
  }, [save])

  // Flush on page switch / leave.
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => { if (stateRef.current === 'dirty' || stateRef.current === 'saving') e.preventDefault() }
    window.addEventListener('beforeunload', before)
    return () => { window.removeEventListener('beforeunload', before); clearTimeout(timer.current); if (stateRef.current === 'dirty') save() }
  }, [save])

  const uploadNewFiles = useCallback((bf: Record<string, any>) => {
    for (const f of Object.values(bf)) {
      if (uploaded.current.has(f.id) || failed.current.has(f.id) || !f.dataURL?.startsWith('data:')) continue
      uploaded.current.add(f.id)
      let blob: Blob
      try { blob = dataURLToBlob(f.dataURL) } catch { failed.current.add(f.id); continue }
      fetch(`/api/drawings/${drawingId}/files/${encodeURIComponent(f.id)}`, {
        method: 'PUT', body: blob, credentials: 'same-origin', headers: { 'Content-Type': f.mimeType, 'X-Workdesk': '1' },
      }).then((r) => { if (!r.ok) throw new Error(String(r.status)) })
        .catch(() => {
          uploaded.current.delete(f.id)
          failed.current.add(f.id)
          setSaveError(new Error('An image could not be uploaded (max 5 MB; png, jpeg, gif, webp or svg). It stays on the canvas but is not saved.'))
        })
    }
  }, [drawingId])

  const onChange = useCallback((elements: readonly any[], appState: any, bf: Record<string, any>) => {
    uploadNewFiles(bf)
    const sel = elements.filter((e) => appState.selectedElementIds?.[e.id] && !e.isDeleted)
    setSelection((prev) => (prev.length === sel.length && prev.every((p, i) => p === sel[i]) ? prev : sel))
    const sv = getSceneVersion(elements.filter((e) => !e.isDeleted))
    if (savedSceneVersion.current === -1) { savedSceneVersion.current = sv; return } // initial render
    if (sv !== savedSceneVersion.current && stateRef.current !== 'conflict') {
      if (stateRef.current !== 'saving') setState('dirty')
      schedule()
    }
  }, [schedule, setState, uploadNewFiles])

  const initialData = useMemo(() => {
    if (!page.data || !files.data) return null
    return {
      elements: page.data.scene.elements as any[],
      appState: { ...page.data.scene.appState, ...MODE_STYLE[mode], theme: 'light' },
      files: Object.fromEntries(files.data.map((f) => [f.id, f])),
      scrollToContent: true,
    }
  }, [page.data, files.data]) // eslint-disable-line react-hooks/exhaustive-deps


  // --- actions ---

  const updateDrawing = useMutation({
    mutationFn: (b: Partial<Drawing>) => patch<Drawing>(`/api/drawings/${drawingId}`, b),
    onSuccess: (d) => { qc.setQueryData(['drawing', drawingId], d); qc.invalidateQueries({ queryKey: ['drawings'] }) },
  })

  const setMode = (m: 'sketch' | 'clean', applyAll: boolean) => {
    const api = apiRef.current
    updateDrawing.mutate({ mode: m })
    api?.updateScene({ appState: MODE_STYLE[m] })
    if (applyAll && api) {
      const font = MODE_STYLE[m].currentItemFontFamily
      api.updateScene({
        elements: api.getSceneElementsIncludingDeleted().map((e: any) => {
          if (e.isDeleted || e.type === 'image' || e.type === 'frame') return e
          const p: any = { roughness: m === 'clean' ? 0 : 1 }
          if (e.type === 'text') p.fontFamily = font
          if (['rectangle', 'diamond'].includes(e.type)) p.roundness = m === 'clean' ? null : { type: 3 }
          return newElementWith(e, p)
        }),
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      })
    }
  }

  const center = () => {
    const a = apiRef.current.getAppState()
    return { x: -a.scrollX + a.width / 2 / a.zoom.value, y: -a.scrollY + a.height / 2 / a.zoom.value }
  }

  const styled = (sk: Skeleton[]): Skeleton[] => {
    const font = MODE_STYLE[mode].currentItemFontFamily
    const rough = mode === 'clean' ? 0 : 1
    return sk.map((s) => {
      const out: Skeleton = { ...s, roughness: rough }
      if (s.type === 'text') out.fontFamily = font
      if (s.label) out.label = { fontFamily: font, ...(s.label as object) }
      if (mode === 'clean' && s.type === 'rectangle' && s.roundness === undefined) out.roundness = null
      return out
    })
  }

  const insert = (skeleton: Skeleton[], extraFiles: any[] = []) => {
    const api = apiRef.current
    if (!api) return
    if (extraFiles.length) api.addFiles(extraFiles)
    const els = convertToExcalidrawElements(styled(skeleton) as any, { regenerateIds: true })
    api.updateScene({
      elements: [...api.getSceneElementsIncludingDeleted(), ...els],
      appState: { selectedElementIds: Object.fromEntries(els.filter((e: any) => !e.containerId).map((e: any) => [e.id, true])) },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
  }

  const insertShape = (s: ShapeDef) => {
    const { x, y } = center()
    if (s.icon) {
      const fileId = `icon-${s.icon}`
      const group = `grp-${Math.random().toString(36).slice(2, 10)}`
      insert([
        { type: 'image', fileId, x: x - 32, y: y - 40, width: 64, height: 64, groupIds: [group] },
        { type: 'text', x: x - 50, y: y + 30, text: s.label, fontSize: 16, textAlign: 'center', groupIds: [group] },
      ], [{ id: fileId, dataURL: iconDataURL(s.icon), mimeType: 'image/svg+xml', created: Date.now() }])
      return
    }
    insert(s.build(x - 80, y - 35))
  }

  const [layoutBusy, setLayoutBusy] = useState(false)
  const runLayout = async (dir: 'RIGHT' | 'DOWN') => {
    const api = apiRef.current
    if (!api) return
    setLayoutBusy(true)
    try {
      const sel = new Set(Object.keys(api.getAppState().selectedElementIds ?? {}))
      const next = await autoLayout(api.getSceneElementsIncludingDeleted(), sel, dir, (e, p) => newElementWith(e as any, p as any))
      if (!next) { setSaveError(new Error('Select at least two shapes (or none for the whole page) to auto-layout.')); return }
      api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.IMMEDIATELY })
      api.scrollToContent(undefined, { fitToContent: true, animate: true })
    } finally {
      setLayoutBusy(false)
    }
  }

  const exportAs = async (kind: 'png' | 'svg' | 'excalidraw' | 'drawio') => {
    const api = apiRef.current
    if (!api || !drawing.data) return
    const name = safeName(drawing.data.title)
    const elements = api.getSceneElements()
    const appState = { ...api.getAppState(), exportBackground: true }
    if (kind === 'png') download(await exportToBlob({ elements, appState, files: api.getFiles(), mimeType: 'image/png', exportPadding: 24 }), `${name}.png`)
    if (kind === 'svg') {
      const svg = await exportToSvg({ elements, appState, files: api.getFiles(), exportPadding: 24 })
      download(new Blob([svg.outerHTML], { type: 'image/svg+xml' }), `${name}.svg`)
    }
    if (kind === 'excalidraw') download(new Blob([serializeAsJSON(elements, api.getAppState(), api.getFiles(), 'local')], { type: 'application/json' }), `${name}.excalidraw`)
    if (kind === 'drawio') {
      await save()
      const pages = await Promise.all((drawing.data.pages ?? []).map(async (p) => {
        const full = p.id === pageId ? { name: p.name, elements } : await get<DrawingPage>(`/api/drawing-pages/${p.id}`).then((d) => ({ name: p.name, elements: d.scene.elements as any[] }))
        return full
      }))
      download(new Blob([toDrawio(pages)], { type: 'application/xml' }), `${name}.drawio`)
    }
  }

  const [mermaidSrc, setMermaidSrc] = useState('flowchart LR\n  user[User] --> caddy[Caddy]\n  caddy --> app[workdesk]\n  app --> db[(Postgres)]')
  const mermaid = useMutation({
    mutationFn: async () => {
      const { parseMermaidToExcalidraw } = await import('@excalidraw/mermaid-to-excalidraw')
      const { elements, files: mf } = await parseMermaidToExcalidraw(mermaidSrc, { themeVariables: { fontSize: '16px' } } as any)
      const { x, y } = center()
      const shifted = (elements as any[]).map((e) => ({ ...e, x: (e.x ?? 0) + x - 200, y: (e.y ?? 0) + y - 150 }))
      insert(shifted as Skeleton[], Object.values(mf ?? {}))
    },
    onSuccess: () => setMenu(null),
  })

  const addPage = useMutation({
    mutationFn: () => post<DrawingPage>(`/api/drawings/${drawingId}/pages`, {}),
    onSuccess: async (p) => { await save(); await qc.invalidateQueries({ queryKey: ['drawing', drawingId] }); switchPage(p.id) },
  })
  const renamePage = useMutation({
    mutationFn: (v: { id: number; name: string }) => patch(`/api/drawing-pages/${v.id}`, { name: v.name }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['drawing', drawingId] }),
  })
  const deletePage = useMutation({
    mutationFn: (pid: number) => del(`/api/drawing-pages/${pid}`),
    onSuccess: async () => { const d = await qc.fetchQuery({ queryKey: ['drawing', drawingId], queryFn: () => get<Drawing>(`/api/drawings/${drawingId}`) }); switchPage(d.pages![0].id) },
  })
  const switchPage = async (pid: number) => {
    if (pid === pageId) return
    clearTimeout(timer.current)
    await save()
    const next = new URLSearchParams(params)
    next.set('page', String(pid))
    setParams(next, { replace: true })
  }

  const resolveConflict = async (keepMine: boolean) => {
    const fresh = await get<DrawingPage>(`/api/drawing-pages/${pageId}`)
    version.current = fresh.version
    if (keepMine) { savedSceneVersion.current = -2; setState('dirty'); save() }
    else { qc.setQueryData(['drawing-page', pageId], fresh); setState('idle'); savedSceneVersion.current = -1 }
  }

  if (drawing.isError) return <div className="p-8"><FormError error={drawing.error} /></div>
  const d = drawing.data
  const status = { idle: '', dirty: 'Unsaved…', saving: 'Saving…', saved: 'Saved', conflict: 'Conflict', error: 'Not saved' }[state]

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 px-3 py-1.5 text-sm">
        <Link to="/canvas" className="btn-ghost p-1.5" aria-label="All drawings"><ArrowLeft size={16} /></Link>
        {d && <input key={d.title} className="w-40 rounded md:w-56 bg-transparent px-1.5 py-1 font-semibold outline-none hover:bg-zinc-100 focus:bg-zinc-100"
          defaultValue={d.title} aria-label="Title" onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== d.title) updateDrawing.mutate({ title: v }) }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />}
        <div className="flex items-center gap-0.5 overflow-x-auto">
          {d?.pages?.map((p) => renaming === p.id ? (
            <input key={p.id} autoFocus defaultValue={p.name} aria-label="Page name" maxLength={80}
              className="w-32 rounded-md border border-brand-400 bg-white px-2 py-0.5 text-sm outline-none"
              onFocus={(e) => e.target.select()}
              onBlur={(e) => { const n = e.target.value.trim(); setRenaming(null); if (n && n !== p.name) renamePage.mutate({ id: p.id, name: n }) }}
              onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { e.preventDefault(); setRenaming(null) } }} />
          ) : (
            <span key={p.id} className={`group flex items-center whitespace-nowrap rounded-md ${p.id === pageId ? 'bg-zinc-200/80 font-medium' : 'text-zinc-500 hover:bg-zinc-100'}`}>
              <button className="px-2 py-1" onClick={() => switchPage(p.id)} onDoubleClick={() => setRenaming(p.id)} title="Double-click to rename">{p.name}</button>
              {(d.pages?.length ?? 0) > 1 && p.id === pageId && (delArmed === p.id
                ? <button className="mr-1 rounded bg-red-600 px-1.5 py-0.5 text-[11px] text-white" onClick={() => { setDelArmed(null); deletePage.mutate(p.id) }} onBlur={() => setDelArmed(null)} autoFocus>Delete page?</button>
                : <button className="mr-1 rounded p-0.5 text-zinc-400 hover:bg-zinc-300 hover:text-zinc-800" aria-label={`Delete ${p.name}`} title="Delete page (and its history)" onClick={() => setDelArmed(p.id)}><X size={12} /></button>)}
            </span>
          ))}
          <button className="btn-ghost p-1" onClick={() => addPage.mutate()} aria-label="Add page" title="Add page"><Plus size={14} /></button>
        </div>
        <div className="ml-auto flex w-full flex-wrap items-center gap-1 lg:w-auto">
          <span className={`mr-1 text-xs ${state === 'conflict' || state === 'error' ? 'text-red-600' : 'text-zinc-400'}`}>{status}</span>
          <div className="flex rounded-md border border-zinc-200 p-0.5" role="group" aria-label="Style">
            {(['sketch', 'clean'] as const).map((m) => (
              <button key={m} className={`rounded px-2 py-0.5 text-xs capitalize ${mode === m ? 'bg-zinc-200 font-medium' : 'text-zinc-500'}`}
                title={m === 'sketch' ? 'New shapes look hand-drawn' : 'New shapes have straight, even lines'} aria-pressed={mode === m}
                onClick={() => { if (mode !== m) { setMode(m, false); setRestyle(m) } }}>{m}</button>
            ))}
          </div>
          {restyle && restyle === mode && (
            <span className="flex items-center gap-1 rounded-md bg-brand-50 px-2 py-0.5 text-xs text-brand-800" role="status">
              New shapes are {restyle}.
              <button className="font-medium underline" onClick={() => { setMode(restyle, true); setRestyle(null) }}>Restyle this page too</button>
              <button className="ml-0.5 text-brand-500 hover:text-brand-800" aria-label="Dismiss" onClick={() => setRestyle(null)}><X size={12} /></button>
            </span>
          )}
          <Tool active={panel === 'shapes'} onClick={() => setPanel(panel === 'shapes' ? null : 'shapes')} icon={Shapes} label="Shapes" />
          <Popover align="right" width="w-56" button={(open, toggle) => <Tool active={open} onClick={toggle} icon={LayoutGrid} label="Layout" disabled={layoutBusy} title="Line shapes up automatically" />}>
            {(close) => (
              <div role="menu" className="text-sm">
                <button role="menuitem" className={ITEM} onClick={() => { close(); runLayout('RIGHT') }}><ArrowRight size={14} />Left to right</button>
                <button role="menuitem" className={ITEM} onClick={() => { close(); runLayout('DOWN') }}><ArrowDown size={14} />Top to bottom</button>
                <p className="border-t border-zinc-100 px-2 pb-1 pt-2 text-xs text-zinc-500">Moves the selected shapes, or the whole page when none is selected.</p>
              </div>
            )}
          </Popover>
          <Tool active={panel === 'props'} onClick={() => setPanel(panel === 'props' ? null : 'props')} icon={SlidersHorizontal} label="Arrange" title="Size, position and order of the selected shapes" />
          <Tool active={menu === 'mermaid'} onClick={() => setMenu(menu === 'mermaid' ? null : 'mermaid')} icon={Sparkles} label="From text" title="Make a diagram from Mermaid text" />
          <Popover align="right" width="w-48" button={(open, toggle) => <Tool active={open} onClick={toggle} icon={Download} label="Export" />}>
            {(close) => (
              <div role="menu" className="text-sm">
                {([['png', 'PNG image'], ['svg', 'SVG image'], ['excalidraw', '.excalidraw file'], ['drawio', '.drawio (all pages)']] as const).map(([k, l]) => (
                  <button key={k} role="menuitem" className={ITEM} onClick={() => { close(); exportAs(k) }}>{l}</button>
                ))}
              </div>
            )}
          </Popover>
          <Tool active={panel === 'history'} onClick={() => setPanel(panel === 'history' ? null : 'history')} icon={History} label="History" title="Earlier versions of this page" />
        </div>
      </div>

      {state === 'conflict' && (
        <div className="flex items-center gap-3 bg-amber-50 px-4 py-1.5 text-sm text-amber-900">
          This page was changed in another tab.
          <button className="underline" onClick={() => resolveConflict(false)}>Load latest</button>
          <button className="underline" onClick={() => resolveConflict(true)}>Keep mine (overwrite)</button>
        </div>
      )}
      {saveError != null && state !== 'conflict' && <div className="flex items-center gap-2 px-4 py-1"><FormError error={saveError} /><button className="text-xs underline" onClick={() => setSaveError(null)}>dismiss</button></div>}

      <div className="relative flex min-h-0 flex-1">
        {panel === 'shapes' && <ShapePanel onPick={insertShape} onClose={() => setPanel(null)} />}
        <div className="relative min-w-0 flex-1">
          {initialData ? (
            <Excalidraw key={pageId} initialData={initialData as any} excalidrawAPI={(api: API) => { apiRef.current = api }}
              onChange={onChange} theme="light" name={d?.title}
              UIOptions={{ canvasActions: { loadScene: true, saveToActiveFile: false, export: false, toggleTheme: false } }}>
              <MainMenu>
                <MainMenu.DefaultItems.LoadScene />
                <MainMenu.DefaultItems.ClearCanvas />
                <MainMenu.Separator />
                <MainMenu.DefaultItems.ChangeCanvasBackground />
                <MainMenu.DefaultItems.Help />
              </MainMenu>
            </Excalidraw>
          ) : <p className="p-6 text-sm text-zinc-500">{page.isError || files.isError ? 'Could not load the drawing.' : 'Loading canvas…'}</p>}
        </div>
        {panel === 'props' && <ArrangePanel api={apiRef.current} selection={selection} onClose={() => setPanel(null)} />}
        {panel === 'history' && <HistoryPanel pageId={pageId} onRestore={(scene) => {
          apiRef.current?.updateScene({ elements: scene.elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY })
          setPanel(null)
        }} onClose={() => setPanel(null)} />}
        {menu === 'mermaid' && (
          <div className="card absolute left-2 right-2 top-2 z-50 p-4 shadow-xl md:left-auto md:right-4 md:top-4 md:w-[28rem]">
            <div className="mb-2 flex items-center justify-between"><h3 className="font-semibold">Mermaid → canvas</h3><button onClick={() => setMenu(null)} aria-label="Close"><X size={16} /></button></div>
            <p className="mb-2 text-xs text-zinc-500">Flowcharts become editable shapes; other diagram types are added as an image.</p>
            <textarea className="input min-h-40 font-mono text-xs" value={mermaidSrc} onChange={(e) => setMermaidSrc(e.target.value)} />
            <div className="mt-2 flex items-center gap-2">
              <button className="btn-primary" disabled={mermaid.isPending} onClick={() => mermaid.mutate()}><LayoutGrid size={14} />Insert</button>
              <FormError error={mermaid.error} />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const ITEM = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100'

// Every tool has its name under (narrow) or beside (wide) its icon.
function Tool({ icon: Icon, label, onClick, active, disabled, title }: { icon: typeof Shapes; label: string; onClick: () => void; active?: boolean; disabled?: boolean; title?: string }) {
  return (
    <button onClick={onClick} disabled={disabled} title={title ?? label}
      className={`btn flex-col gap-0.5 px-2 py-1 text-[11px] lg:flex-row lg:gap-1.5 lg:text-sm ${active ? 'bg-brand-50 text-brand-700' : 'text-zinc-600 hover:bg-zinc-100'}`}>
      <Icon size={15} /><span>{label}</span>
    </button>
  )
}

function ShapePanel({ onPick, onClose }: { onPick: (s: ShapeDef) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  return (
    <aside className="absolute inset-y-0 left-0 z-20 flex w-64 shrink-0 flex-col border-r border-zinc-200 bg-white shadow-xl md:static md:shadow-none">
      <div className="flex items-center gap-2 border-b border-zinc-200 p-2">
        <input className="input py-1 text-sm" placeholder="Search shapes" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <button className="btn-ghost p-1" onClick={onClose} aria-label="Close shapes"><X size={14} /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {LIBRARY.map((cat) => {
          const shapes = cat.shapes.filter((s) => !q || s.label.toLowerCase().includes(q.toLowerCase()))
          if (!shapes.length) return null
          return (
            <section key={cat.name} className="mb-3">
              <h4 className="mb-1 px-1 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{cat.name}</h4>
              <div className="grid grid-cols-3 gap-1">
                {shapes.map((s) => (
                  <button key={s.key} onClick={() => onPick(s)} title={`Insert ${s.label}`}
                    className="flex flex-col items-center gap-1 rounded-md border border-transparent p-1.5 text-[11px] leading-tight text-zinc-600 hover:border-zinc-200 hover:bg-zinc-50">
                    {s.icon ? <img src={iconDataURL(s.icon)} alt="" className="h-8 w-8" /> : <ShapeGlyph k={s.key} />}
                    <span className="line-clamp-2 text-center">{s.label}</span>
                  </button>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </aside>
  )
}

function ShapeGlyph({ k }: { k: string }) {
  const c = 'h-8 w-8 stroke-current text-zinc-500'
  if (k.includes('decision') || k.includes('gw')) return <svg viewBox="0 0 32 32" className={c} fill="none" strokeWidth="2"><path d="M16 3l13 13-13 13L3 16z" /></svg>
  if (k.includes('start') || k.includes('end')) return <svg viewBox="0 0 32 32" className={c} fill="none" strokeWidth="2"><ellipse cx="16" cy="16" rx="13" ry="9" /></svg>
  if (k.includes('arrow')) return <svg viewBox="0 0 32 32" className={c} fill="none" strokeWidth="2"><path d="M3 10h14v12h12M24 17l5 5-5 5" /></svg>
  if (k.includes('class')) return <svg viewBox="0 0 32 32" className={c} fill="none" strokeWidth="2"><rect x="4" y="4" width="24" height="24" /><path d="M4 11h24M4 19h24" /></svg>
  if (k.startsWith('ct-') || k.includes('cluster') || k.includes('ns') || k.includes('pkg') || k.includes('lane')) return <svg viewBox="0 0 32 32" className={c} fill="none" strokeWidth="2" strokeDasharray="4 3"><rect x="3" y="5" width="26" height="22" rx="2" /></svg>
  return <svg viewBox="0 0 32 32" className={c} fill="none" strokeWidth="2"><rect x="4" y="8" width="24" height="16" rx="3" /></svg>
}

// draw.io-like "Arrange" panel: exact geometry, rotation, lock.
function ArrangePanel({ api, selection, onClose }: { api: API; selection: any[]; onClose: () => void }) {
  const one = selection.length === 1 ? selection[0] : null
  const apply = (patch: Record<string, number | boolean>) => {
    if (!api || !one) return
    const dx = 'x' in patch ? (patch.x as number) - one.x : 0
    const dy = 'y' in patch ? (patch.y as number) - one.y : 0
    const bound = new Set((one.boundElements ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.id))
    api.updateScene({
      elements: api.getSceneElementsIncludingDeleted().map((e: any) => {
        if (e.id === one.id) return newElementWith(e, patch as any)
        if (bound.has(e.id) && (dx || dy)) return newElementWith(e, { x: e.x + dx, y: e.y + dy })
        return e
      }),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    })
  }
  const num = (label: string, key: 'x' | 'y' | 'width' | 'height', value: number) => (
    <label className="block">
      <span className="label">{label}</span>
      <input className="input py-1" type="number" key={`${one?.id}-${key}-${Math.round(value)}`} defaultValue={Math.round(value)}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
        onBlur={(e) => { const v = Number(e.target.value); if (Number.isFinite(v) && Math.round(v) !== Math.round(value) && (key === 'x' || key === 'y' || v > 0)) apply({ [key]: v }) }} />
    </label>
  )
  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-56 shrink-0 border-l border-zinc-200 bg-white p-3 text-sm shadow-xl md:static md:shadow-none">
      <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">Arrange</h3><button onClick={onClose} aria-label="Close arrange"><X size={14} /></button></div>
      {!one ? <p className="text-xs text-zinc-500">{selection.length ? `${selection.length} elements selected. Select one to edit its geometry. Use Layout → / ↓ to arrange several.` : 'Select a shape.'}</p> : (
        <div className="space-y-2">
          <p className="text-xs capitalize text-zinc-500">{one.type}</p>
          <div className="grid grid-cols-2 gap-2">
            {num('X', 'x', one.x)}{num('Y', 'y', one.y)}{num('Width', 'width', one.width)}{num('Height', 'height', one.height)}
          </div>
          <label className="block">
            <span className="label">Rotation (°)</span>
            <input className="input py-1" type="number" key={`${one.id}-a-${one.angle}`} defaultValue={Math.round((one.angle * 180) / Math.PI)}
              onBlur={(e) => apply({ angle: (Number(e.target.value) * Math.PI) / 180 })} />
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={!!one.locked} onChange={(e) => apply({ locked: e.target.checked })} />Locked</label>
        </div>
      )}
    </aside>
  )
}

function HistoryPanel({ pageId, onRestore, onClose }: { pageId: number; onRestore: (scene: DrawingPage['scene']) => void; onClose: () => void }) {
  const versions = useQuery({ queryKey: ['drawing-versions', pageId], queryFn: () => get<{ items: DrawingVersion[] }>(`/api/drawing-pages/${pageId}/versions`) })
  const restore = useMutation({
    mutationFn: (vid: number) => get<DrawingVersion>(`/api/drawing-pages/${pageId}/versions/${vid}`),
    onSuccess: (v) => v.scene && onRestore(v.scene),
  })
  return (
    <aside className="absolute inset-y-0 right-0 z-20 w-64 shrink-0 overflow-y-auto border-l border-zinc-200 bg-white p-3 text-sm shadow-xl md:static md:shadow-none">
      <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold">Page history</h3><button onClick={onClose} aria-label="Close history"><X size={14} /></button></div>
      <p className="mb-2 text-xs text-zinc-500">Restoring replaces the canvas (undo with {shortcut('Ctrl+Z')}) and saves as a new version.</p>
      <ul className="space-y-1">
        {versions.data?.items.map((v, i) => (
          <li key={v.id} className="flex items-center justify-between rounded px-2 py-1.5 hover:bg-zinc-50">
            <span><span className="block">{fullTime(v.updated_at)}</span><span className="text-xs text-zinc-500">v{v.version} · {v.elements} elements{i === 0 ? ' · current' : ''}</span></span>
            {i > 0 && <button className="text-xs text-brand-600 hover:underline" disabled={restore.isPending} onClick={() => restore.mutate(v.id)}>Restore</button>}
          </li>
        ))}
      </ul>
      <FormError error={restore.error} />
    </aside>
  )
}
