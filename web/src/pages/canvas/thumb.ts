/* eslint-disable @typescript-eslint/no-explicit-any -- Excalidraw scene objects are loosely typed here on purpose */
// Drawing thumbnails: the first page drawn small as a PNG. The editor makes
// one after saving; the list draws any that are missing or stale (the server
// knows which page version each picture shows), so a drawing made by import,
// the API or a quick visit still gets a correct picture.
import type { DrawingPage } from '../../lib/types'

const MAX = 800 // sharp on high-density screens; well under the 1 MB limit

// Images are drawing-wide (Excalidraw file id → data URL).
export async function loadFiles(drawingId: number): Promise<any[]> {
  const res = await fetch(`/api/drawings/${drawingId}/files`, { credentials: 'same-origin' })
  if (!res.ok) throw new Error(`files ${res.status}`)
  const { items } = (await res.json()) as { items: string[] }
  const out: any[] = []
  for (const fid of items) {
    const r = await fetch(`/api/drawings/${drawingId}/files/${encodeURIComponent(fid)}`, { credentials: 'same-origin' })
    if (!r.ok) continue
    const blob = await r.blob()
    out.push({ id: fid, dataURL: await blobToDataURL(blob), mimeType: blob.type || 'image/png', created: Date.now() })
  }
  return out
}

export async function blobToDataURL(b: Blob): Promise<string> {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = rej; r.readAsDataURL(b) })
}

// Excalidraw loads the fonts the text needs before drawing (from our own
// /fonts, see theme-init.ts), so labels are measured in the right font.
export async function renderThumb(elements: readonly any[], appState: Record<string, any>, files: Record<string, any>): Promise<Blob> {
  const { exportToBlob, restoreElements } = await import('@excalidraw/excalidraw')
  return exportToBlob({
    // Restored like the editor does on load, so a scene saved by import or the
    // API with missing fields draws the same as it opens.
    elements: restoreElements(elements as any, null),
    appState: { ...appState, viewBackgroundColor: appState.viewBackgroundColor || '#ffffff', exportBackground: true, exportWithDarkMode: false },
    files: files as any, maxWidthOrHeight: MAX, mimeType: 'image/png',
  })
}

export async function putThumb(drawingId: number, pageId: number, version: number, blob: Blob): Promise<void> {
  const r = await fetch(`/api/drawings/${drawingId}/thumbnail?page=${pageId}&version=${version}`, {
    method: 'PUT', body: blob, credentials: 'same-origin', headers: { 'Content-Type': 'image/png', 'X-Workdesk': '1' },
  })
  if (!r.ok) throw new Error(`thumbnail ${r.status}`)
}

// Draw a drawing's first page from what is saved, and store it.
export async function redrawThumb(drawingId: number, pageId: number): Promise<Blob> {
  const pr = await fetch(`/api/drawing-pages/${pageId}`, { credentials: 'same-origin' })
  if (!pr.ok) throw new Error(`page ${pr.status}`)
  const page = (await pr.json()) as DrawingPage
  const files = Object.fromEntries((await loadFiles(drawingId)).map((f) => [f.id, f]))
  const blob = await renderThumb(page.scene.elements, page.scene.appState ?? {}, files)
  // Best effort: someone who may only view still sees the fresh picture.
  await putThumb(drawingId, pageId, page.version, blob).catch(() => {})
  return blob
}
