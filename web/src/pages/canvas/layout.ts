import ELK from 'elkjs/lib/elk.bundled.js'

// Auto-layout (draw.io "Arrange > Layout") for Excalidraw scenes using ELK's
// layered algorithm. Groups and shapes with bound text move as one unit;
// arrows bound to two units are re-routed.

type El = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export type Direction = 'RIGHT' | 'DOWN'

const elk = new ELK()

export async function autoLayout(elements: readonly El[], selected: Set<string>, direction: Direction, bump: (el: El, patch: Partial<El>) => El): Promise<El[] | null> {
  const live = elements.filter((e) => !e.isDeleted)
  const isShape = (e: El) => e.type !== 'arrow' && e.type !== 'line' && !(e.type === 'text' && e.containerId)
  const pool = live.filter((e) => isShape(e) && (selected.size === 0 || selected.has(e.id)))
  if (pool.length < 2) return null

  // Units: outermost group, or the element itself.
  const unitOf = new Map<string, string>()
  const members = new Map<string, El[]>()
  for (const e of pool) {
    const u = e.groupIds?.length ? `g:${e.groupIds[e.groupIds.length - 1]}` : e.id
    unitOf.set(e.id, u)
    members.set(u, [...(members.get(u) ?? []), e])
  }
  // Bound text follows its container.
  for (const e of live) if (e.type === 'text' && e.containerId && unitOf.has(e.containerId)) unitOf.set(e.id, unitOf.get(e.containerId)!)

  const box = (els: El[]) => {
    const x1 = Math.min(...els.map((e) => e.x)), y1 = Math.min(...els.map((e) => e.y))
    const x2 = Math.max(...els.map((e) => e.x + e.width)), y2 = Math.max(...els.map((e) => e.y + e.height))
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 }
  }
  const boxes = new Map([...members].map(([u, els]) => [u, box(els)]))
  const arrows = live.filter((e) => e.type === 'arrow' && e.startBinding && e.endBinding)
  const edges = arrows.flatMap((a) => {
    const s = unitOf.get(a.startBinding.elementId), t = unitOf.get(a.endBinding.elementId)
    return s && t && s !== t ? [{ id: a.id, sources: [s], targets: [t] }] : []
  })

  const graph = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': direction,
      'elk.spacing.nodeNode': '60',
      'elk.layered.spacing.nodeNodeBetweenLayers': '100',
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.separateConnectedComponents': 'true',
    },
    children: [...boxes].map(([id, b]) => ({ id, width: b.width, height: b.height })),
    edges,
  })

  // Keep the arrangement where it was: align new top-left with the old one.
  const old = box([...boxes.values()].map((b) => ({ ...b })))
  const minX = Math.min(...graph.children!.map((c) => c.x ?? 0)), minY = Math.min(...graph.children!.map((c) => c.y ?? 0))
  const delta = new Map<string, [number, number]>()
  const placed = new Map<string, { x: number; y: number; width: number; height: number }>()
  for (const c of graph.children!) {
    const b = boxes.get(c.id)!
    const nx = old.x + (c.x ?? 0) - minX, ny = old.y + (c.y ?? 0) - minY
    delta.set(c.id, [nx - b.x, ny - b.y])
    placed.set(c.id, { ...b, x: nx, y: ny })
  }

  return elements.map((e) => {
    const u = unitOf.get(e.id)
    if (u && delta.has(u)) {
      const [dx, dy] = delta.get(u)!
      return dx || dy ? bump(e, { x: e.x + dx, y: e.y + dy }) : e
    }
    if (e.type === 'arrow' && e.startBinding && e.endBinding) {
      const s = placed.get(unitOf.get(e.startBinding.elementId) ?? ''), t = placed.get(unitOf.get(e.endBinding.elementId) ?? '')
      if (!s || !t) return e
      const right = direction === 'RIGHT'
      const sx = right ? s.x + s.width : s.x + s.width / 2, sy = right ? s.y + s.height / 2 : s.y + s.height
      const tx = right ? t.x : t.x + t.width / 2, ty = right ? t.y + t.height / 2 : t.y
      const dx = tx - sx, dy = ty - sy
      const points = Math.abs(right ? dy : dx) < 1 ? [[0, 0], [dx, dy]]
        : right ? [[0, 0], [dx / 2, 0], [dx / 2, dy], [dx, dy]] : [[0, 0], [0, dy / 2], [dx, dy / 2], [dx, dy]]
      return bump(e, {
        x: sx, y: sy, points, width: Math.abs(dx), height: Math.abs(dy), elbowed: false,
        roundness: null, fixedSegments: null, startArrowhead: e.startArrowhead, endArrowhead: e.endArrowhead,
      })
    }
    return e
  })
}

