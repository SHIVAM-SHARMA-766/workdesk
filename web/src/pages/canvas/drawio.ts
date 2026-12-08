import { inflateRaw } from 'pako'

// Conversion between draw.io (mxGraph XML) and Excalidraw. Import produces
// Excalidraw "skeleton" elements (fed to convertToExcalidrawElements); export
// writes plain, uncompressed mxGraph XML that draw.io/diagrams.net opens.

export type Skeleton = Record<string, unknown> & { type: string }
export interface DrawioPage { name: string; elements: Skeleton[] }

const decodeHtml = (s: string) => {
  const d = new DOMParser().parseFromString(`<!doctype html><body>${s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p)>/gi, '\n')}`, 'text/html')
  return (d.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim()
}

function parseStyle(style: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of style.split(';')) {
    if (!part) continue
    const i = part.indexOf('=')
    if (i === -1) out[part] = '1'
    else out[part.slice(0, i)] = part.slice(i + 1)
  }
  return out
}

// <diagram> content is either a child <mxGraphModel> or base64(deflateRaw(encodeURIComponent(xml))).
function diagramModel(diagram: Element): Element | null {
  const direct = diagram.querySelector('mxGraphModel')
  if (direct) return direct
  const text = (diagram.textContent ?? '').trim()
  if (!text) return null
  const bin = Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
  const xml = decodeURIComponent(new TextDecoder().decode(inflateRaw(bin)))
  return new DOMParser().parseFromString(xml, 'application/xml').querySelector('mxGraphModel')
}

const colour = (c?: string) => (c && c !== 'none' && /^#[0-9a-f]{3,8}$/i.test(c) ? c : undefined)

export function parseDrawio(xml: string): DrawioPage[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('Not a valid draw.io file (XML parse error).')
  const diagrams = [...doc.querySelectorAll('diagram')]
  const models: { name: string; model: Element }[] = diagrams.length
    ? diagrams.flatMap((d, i) => { const m = diagramModel(d); return m ? [{ name: d.getAttribute('name') || `Page ${i + 1}`, model: m }] : [] })
    : [...doc.querySelectorAll('mxGraphModel')].map((m, i) => ({ name: `Page ${i + 1}`, model: m }))
  if (!models.length) throw new Error('No diagrams found in this file.')

  return models.map(({ name, model }) => {
    const cells = [...model.querySelectorAll('mxCell')]
    const byId = new Map(cells.map((c) => [c.getAttribute('id') ?? '', c]))
    // Absolute position: mxGeometry is relative to a vertex parent (groups, swimlanes).
    const absOrigin = (cell: Element): [number, number] => {
      const parent = byId.get(cell.getAttribute('parent') ?? '')
      if (!parent || parent.getAttribute('vertex') !== '1') return [0, 0]
      const g = parent.querySelector(':scope > mxGeometry')
      const [px, py] = absOrigin(parent)
      return [px + Number(g?.getAttribute('x') ?? 0), py + Number(g?.getAttribute('y') ?? 0)]
    }
    const out: Skeleton[] = []
    const ids = new Set<string>()
    const geom = new Map<string, { x: number; y: number; w: number; h: number }>()
    for (const c of cells) {
      if (c.getAttribute('vertex') !== '1') continue
      const g = c.querySelector(':scope > mxGeometry')
      if (!g) continue
      const id = `d${c.getAttribute('id')}`
      const st = parseStyle(c.getAttribute('style') ?? '')
      const [ox, oy] = absOrigin(c)
      const x = ox + Number(g.getAttribute('x') ?? 0), y = oy + Number(g.getAttribute('y') ?? 0)
      const width = Math.max(Number(g.getAttribute('width') ?? 80), 10), height = Math.max(Number(g.getAttribute('height') ?? 40), 10)
      const text = decodeHtml(c.getAttribute('value') ?? '')
      const strokeColor = colour(st.strokeColor) ?? '#1e1e1e'
      const backgroundColor = colour(st.fillColor) ?? 'transparent'
      if ('text' in st || st.shape === 'text') {
        if (text) out.push({ type: 'text', id, x, y, text, fontSize: Number(st.fontSize ?? 16), strokeColor: colour(st.fontColor) ?? strokeColor })
        continue
      }
      const type = 'ellipse' in st || st.shape === 'ellipse' ? 'ellipse' : 'rhombus' in st || st.shape === 'rhombus' ? 'diamond' : 'rectangle'
      const shape: Skeleton = {
        type, id, x, y, width, height, strokeColor, backgroundColor,
        fillStyle: 'solid', roundness: st.rounded === '1' ? { type: 3 } : null,
      }
      if (text) shape.label = { text, fontSize: Number(st.fontSize ?? 16), strokeColor: colour(st.fontColor) ?? strokeColor }
      if ('swimlane' in st) { shape.backgroundColor = 'transparent'; shape.strokeStyle = 'dashed' }
      out.push(shape)
      ids.add(id)
      geom.set(id, { x, y, w: width, h: height })
    }
    for (const c of cells) {
      if (c.getAttribute('edge') !== '1') continue
      const st = parseStyle(c.getAttribute('style') ?? '')
      const src = `d${c.getAttribute('source')}`, dst = `d${c.getAttribute('target')}`
      const g = c.querySelector(':scope > mxGeometry')
      const pt = (as: string) => { const p = g?.querySelector(`mxPoint[as="${as}"]`); return p ? [Number(p.getAttribute('x') ?? 0), Number(p.getAttribute('y') ?? 0)] : null }
      const text = decodeHtml(c.getAttribute('value') ?? '')
      const arrow: Skeleton = {
        type: 'arrow', x: 0, y: 0, strokeColor: colour(st.strokeColor) ?? '#1e1e1e',
        endArrowhead: st.endArrow === 'none' ? null : 'arrow', startArrowhead: st.startArrow && st.startArrow !== 'none' ? 'arrow' : null,
        elbowed: st.edgeStyle === 'orthogonalEdgeStyle' || st.edgeStyle === 'elbowEdgeStyle',
      }
      if (ids.has(src)) arrow.start = { id: src }
      if (ids.has(dst)) arrow.end = { id: dst }
      if (arrow.start && arrow.end) {
        // The converter binds the ends but does not route them: start/end on the
        // facing sides of the two shapes.
        const a = geom.get(src)!, b = geom.get(dst)!
        const acx = a.x + a.w / 2, acy = a.y + a.h / 2, bcx = b.x + b.w / 2, bcy = b.y + b.h / 2
        const horizontal = Math.abs(bcx - acx) * a.h >= Math.abs(bcy - acy) * a.w
        const [sx, sy, ex, ey] = horizontal
          ? (bcx >= acx ? [a.x + a.w, acy, b.x, bcy] : [a.x, acy, b.x + b.w, bcy])
          : (bcy >= acy ? [acx, a.y + a.h, bcx, b.y] : [acx, a.y, bcx, b.y + b.h])
        Object.assign(arrow, { x: sx, y: sy, width: Math.abs(ex - sx), height: Math.abs(ey - sy), points: [[0, 0], [ex - sx, ey - sy]] })
      }
      if (!arrow.start || !arrow.end) {
        // Free-floating edge: use its explicit points.
        const a = pt('sourcePoint'), b = pt('targetPoint')
        if (!a || !b) continue
        Object.assign(arrow, { x: a[0], y: a[1], points: [[0, 0], [b[0] - a[0], b[1] - a[1]]] })
        delete arrow.start; delete arrow.end
      }
      if (text) arrow.label = { text }
      out.push(arrow)
    }
    return { name, elements: out }
  })
}

// --- export ---

type El = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const xmlEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
const txt = (s: string) => xmlEsc(s).replace(/\n/g, '&#10;')

export function toDrawio(pages: { name: string; elements: El[] }[]): string {
  const diagrams = pages.map((p, pi) => {
    const els = p.elements.filter((e) => !e.isDeleted)
    const byId = new Map(els.map((e) => [e.id, e]))
    const boundText = (e: El) => {
      const t = (e.boundElements ?? []).find((b: El) => b.type === 'text')
      return t ? (byId.get(t.id)?.text ?? '') : ''
    }
    const cells: string[] = []
    for (const e of els) {
      const fill = e.backgroundColor && e.backgroundColor !== 'transparent' ? e.backgroundColor : 'none'
      const common = `strokeColor=${e.strokeColor ?? '#000000'};fillColor=${fill};whiteSpace=wrap;html=1;${e.roundness ? 'rounded=1;' : ''}${e.strokeStyle === 'dashed' ? 'dashed=1;' : ''}`
      const geo = `<mxGeometry x="${Math.round(e.x)}" y="${Math.round(e.y)}" width="${Math.round(e.width)}" height="${Math.round(e.height)}" as="geometry"/>`
      const id = xmlEsc(String(e.id))
      switch (e.type) {
        case 'rectangle':
        case 'ellipse':
        case 'diamond': {
          const shape = e.type === 'ellipse' ? 'ellipse;' : e.type === 'diamond' ? 'rhombus;' : ''
          cells.push(`<mxCell id="${id}" value="${txt(boundText(e))}" style="${shape}${common}" vertex="1" parent="1">${geo}</mxCell>`)
          break
        }
        case 'text':
          if (e.containerId && byId.has(e.containerId)) break // exported as the container's label
          cells.push(`<mxCell id="${id}" value="${txt(e.text ?? '')}" style="text;html=1;fontSize=${e.fontSize ?? 16};fontColor=${e.strokeColor ?? '#000000'};" vertex="1" parent="1">${geo}</mxCell>`)
          break
        case 'frame':
          cells.push(`<mxCell id="${id}" value="${txt(e.name ?? '')}" style="swimlane;startSize=24;fillColor=none;" vertex="1" parent="1">${geo}</mxCell>`)
          break
        case 'arrow':
        case 'line': {
          const pts: number[][] = e.points ?? [[0, 0], [e.width, e.height]]
          const first = pts[0], last = pts[pts.length - 1]
          const src = e.startBinding?.elementId, dst = e.endBinding?.elementId
          const style = `${e.elbowed ? 'edgeStyle=orthogonalEdgeStyle;' : ''}endArrow=${e.type === 'arrow' && e.endArrowhead ? 'classic' : 'none'};startArrow=${e.startArrowhead ? 'classic' : 'none'};strokeColor=${e.strokeColor ?? '#000000'};html=1;`
          const mid = pts.slice(1, -1).map((q) => `<mxPoint x="${Math.round(e.x + q[0])}" y="${Math.round(e.y + q[1])}"/>`).join('')
          cells.push(`<mxCell id="${id}" value="${txt(boundText(e))}" style="${style}" edge="1" parent="1"${src && byId.has(src) ? ` source="${xmlEsc(src)}"` : ''}${dst && byId.has(dst) ? ` target="${xmlEsc(dst)}"` : ''}>` +
            `<mxGeometry relative="1" as="geometry"><mxPoint x="${Math.round(e.x + first[0])}" y="${Math.round(e.y + first[1])}" as="sourcePoint"/>` +
            `<mxPoint x="${Math.round(e.x + last[0])}" y="${Math.round(e.y + last[1])}" as="targetPoint"/>${mid ? `<Array as="points">${mid}</Array>` : ''}</mxGeometry></mxCell>`)
          break
        }
        default: // freedraw, image, embeds: no faithful mxGraph equivalent
      }
    }
    return `<diagram id="p${pi}" name="${xmlEsc(p.name)}"><mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/>${cells.join('')}</root></mxGraphModel></diagram>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="workdesk" type="device">${diagrams.join('')}</mxfile>\n`
}

// Apply the clean style (no roughness, Nunito) to imported skeletons.
export function cleanStyle(els: Skeleton[], nunito: number): Skeleton[] {
  return els.map((e) => {
    const out: Skeleton = { ...e, roughness: 0 }
    if (e.type === 'text') out.fontFamily = nunito
    if (e.label) out.label = { ...(e.label as object), fontFamily: nunito }
    return out
  })
}
