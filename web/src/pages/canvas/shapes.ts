// draw.io-style shape library built from Excalidraw skeleton elements.
// Icons are our own minimal SVGs (no third-party icon licences involved).

import type { Skeleton } from './drawio'

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 48 48" fill="none" stroke="#1e3a5f" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`

export const ICONS: Record<string, string> = {
  server: svg('<rect x="8" y="6" width="32" height="12" rx="2"/><rect x="8" y="22" width="32" height="12" rx="2"/><circle cx="14" cy="12" r="1.4" fill="#1e3a5f"/><circle cx="14" cy="28" r="1.4" fill="#1e3a5f"/><path d="M22 12h12M22 28h12M16 34v6M32 34v6M10 42h28"/>'),
  database: svg('<ellipse cx="24" cy="10" rx="14" ry="5"/><path d="M10 10v28c0 2.8 6.3 5 14 5s14-2.2 14-5V10"/><path d="M10 19c0 2.8 6.3 5 14 5s14-2.2 14-5M10 28c0 2.8 6.3 5 14 5s14-2.2 14-5"/>'),
  cloud: svg('<path d="M14 36h21a8 8 0 0 0 1-15.9A11 11 0 0 0 15 18a9 9 0 0 0-1 18z"/>'),
  user: svg('<circle cx="24" cy="16" r="8"/><path d="M8 42c1.5-8.5 8-13 16-13s14.5 4.5 16 13"/>'),
  globe: svg('<circle cx="24" cy="24" r="17"/><path d="M7 24h34M24 7c5 5 7 11 7 17s-2 12-7 17c-5-5-7-11-7-17s2-12 7-17z"/>'),
  firewall: svg('<path d="M24 5l15 6v11c0 10-6.5 17-15 21C15.5 39 9 32 9 22V11z"/><path d="M17 23l5 5 9-10"/>'),
  router: svg('<rect x="6" y="26" width="36" height="12" rx="3"/><path d="M14 32h.01M20 32h.01M30 26V16M24 12a9 9 0 0 1 12 0M20 8a15 15 0 0 1 20 0"/>'),
  balancer: svg('<circle cx="24" cy="10" r="5"/><circle cx="10" cy="38" r="5"/><circle cx="24" cy="38" r="5"/><circle cx="38" cy="38" r="5"/><path d="M24 15v18M22 14L12 33M26 14l10 19"/>'),
  queue: svg('<rect x="6" y="14" width="36" height="20" rx="3"/><path d="M14 14v20M22 14v20M30 14v20"/><path d="M42 24h4M2 24h4"/>'),
  storage: svg('<path d="M8 14l16-8 16 8-16 8z"/><path d="M8 14v20l16 8 16-8V14M24 22v20"/>'),
  container: svg('<rect x="6" y="12" width="36" height="26" rx="2"/><path d="M12 12v26M18 12v26M24 12v26M30 12v26M36 12v26"/>'),
  function: svg('<rect x="6" y="6" width="36" height="36" rx="6"/><path d="M18 34l8-20M26 14c2-4 6-4 8-2M20 24h10"/>'),
  laptop: svg('<rect x="10" y="10" width="28" height="20" rx="2"/><path d="M4 36h40l-3 4H7z"/>'),
  phone: svg('<rect x="15" y="4" width="18" height="40" rx="3"/><path d="M22 38h4"/>'),
  lock: svg('<rect x="10" y="21" width="28" height="21" rx="3"/><path d="M16 21v-6a8 8 0 0 1 16 0v6M24 29v5"/>'),
  mail: svg('<rect x="6" y="10" width="36" height="28" rx="3"/><path d="M6 13l18 13 18-13"/>'),
  monitor: svg('<path d="M4 34h8l5-14 7 22 7-28 5 20h8"/>'),
  key: svg('<circle cx="16" cy="30" r="9"/><path d="M22 24l18-18M34 12l5 5M30 16l4 4"/>'),
}

export interface ShapeDef {
  key: string
  label: string
  icon?: string // ICONS key: inserted as an image with a caption
  build: (x: number, y: number) => Skeleton[]
}

const box = (x: number, y: number, text: string, extra: Partial<Skeleton> = {}): Skeleton => ({
  type: 'rectangle', x, y, width: 160, height: 70, label: { text }, roundness: { type: 3 }, ...extra,
})

const K8S = { strokeColor: '#326ce5', backgroundColor: '#e8efff', fillStyle: 'solid' }

export const LIBRARY: { name: string; shapes: ShapeDef[] }[] = [
  {
    name: 'Infra & network',
    shapes: Object.entries({
      server: 'Server', database: 'Database', cloud: 'Cloud', user: 'User', globe: 'Internet', firewall: 'Firewall',
      router: 'Router', balancer: 'Load balancer', queue: 'Queue', storage: 'Object storage', container: 'Container',
      function: 'Function', laptop: 'Laptop', phone: 'Mobile', lock: 'Secrets', mail: 'Email', monitor: 'Monitoring', key: 'IAM',
    }).map(([icon, label]) => ({ key: icon, label, icon, build: () => [] })),
  },
  {
    name: 'Kubernetes',
    shapes: [
      { key: 'k8s-cluster', label: 'Cluster', build: (x, y) => [{ type: 'frame', x, y, width: 520, height: 320, name: 'Cluster' } as Skeleton] },
      { key: 'k8s-ns', label: 'Namespace', build: (x, y) => [{ type: 'rectangle', x, y, width: 360, height: 220, strokeStyle: 'dashed', strokeColor: '#326ce5', label: { text: 'namespace', verticalAlign: 'top' } }] },
      ...['Pod', 'Deployment', 'StatefulSet', 'Service', 'Ingress', 'ConfigMap', 'Secret', 'PVC', 'Node', 'Job', 'CronJob', 'HPA'].map((k) => ({
        key: `k8s-${k}`, label: k, build: (x: number, y: number) => [box(x, y, k, { ...K8S, width: 140, height: 56 })],
      })),
    ],
  },
  {
    name: 'Flowchart',
    shapes: [
      { key: 'fc-start', label: 'Start / end', build: (x, y) => [{ type: 'ellipse', x, y, width: 150, height: 60, label: { text: 'Start' } }] },
      { key: 'fc-process', label: 'Process', build: (x, y) => [box(x, y, 'Process', { roundness: null })] },
      { key: 'fc-decision', label: 'Decision', build: (x, y) => [{ type: 'diamond', x, y, width: 150, height: 110, label: { text: 'Yes?' } }] },
      { key: 'fc-io', label: 'Input / output', build: (x, y) => [box(x, y, 'Input', { backgroundColor: '#fff3bf', fillStyle: 'solid' })] },
      { key: 'fc-note', label: 'Note', build: (x, y) => [box(x, y, 'Note', { backgroundColor: '#ffec99', fillStyle: 'solid', strokeColor: '#e9b500', width: 150, height: 90, label: { text: 'Note', textAlign: 'left', verticalAlign: 'top' } })] },
      { key: 'fc-arrow', label: 'Connector', build: (x, y) => [{ type: 'arrow', x, y, width: 160, height: 0, points: [[0, 0], [160, 0]], elbowed: true }] },
    ],
  },
  {
    name: 'UML',
    shapes: [
      {
        key: 'uml-class', label: 'Class', build: (x, y) => [
          { type: 'rectangle', x, y, width: 200, height: 34, label: { text: 'ClassName' }, backgroundColor: '#f1f3f5', fillStyle: 'solid' },
          { type: 'rectangle', x, y: y + 34, width: 200, height: 54, label: { text: '- field: Type', textAlign: 'left' } },
          { type: 'rectangle', x, y: y + 88, width: 200, height: 54, label: { text: '+ method(): Type', textAlign: 'left' } },
        ],
      },
      { key: 'uml-actor', label: 'Actor', icon: 'user', build: () => [] },
      { key: 'uml-component', label: 'Component', build: (x, y) => [box(x, y, '«component»\nName', { roundness: null })] },
      { key: 'uml-pkg', label: 'Package', build: (x, y) => [{ type: 'frame', x, y, width: 300, height: 200, name: 'package' } as Skeleton] },
    ],
  },
  {
    name: 'BPMN',
    shapes: [
      { key: 'bpmn-start', label: 'Start event', build: (x, y) => [{ type: 'ellipse', x, y, width: 48, height: 48, strokeColor: '#2f9e44', strokeWidth: 2 }] },
      { key: 'bpmn-end', label: 'End event', build: (x, y) => [{ type: 'ellipse', x, y, width: 48, height: 48, strokeColor: '#e03131', strokeWidth: 4 }] },
      { key: 'bpmn-task', label: 'Task', build: (x, y) => [box(x, y, 'Task', { width: 140, height: 80 })] },
      { key: 'bpmn-gw', label: 'Gateway', build: (x, y) => [{ type: 'diamond', x, y, width: 64, height: 64, label: { text: '×', fontSize: 28 } }] },
      { key: 'bpmn-lane', label: 'Swimlane', build: (x, y) => [{ type: 'frame', x, y, width: 700, height: 180, name: 'Lane' } as Skeleton] },
    ],
  },
  {
    name: 'Containers',
    shapes: [
      { key: 'ct-frame', label: 'Frame', build: (x, y) => [{ type: 'frame', x, y, width: 400, height: 260, name: 'Frame' } as Skeleton] },
      { key: 'ct-group', label: 'Group box', build: (x, y) => [{ type: 'rectangle', x, y, width: 400, height: 260, strokeStyle: 'dashed', label: { text: 'Group', verticalAlign: 'top' } }] },
      { key: 'ct-vpc', label: 'VPC / network', build: (x, y) => [{ type: 'rectangle', x, y, width: 480, height: 300, strokeColor: '#2f9e44', strokeStyle: 'dashed', label: { text: 'VPC 10.0.0.0/16', verticalAlign: 'top' } }] },
      { key: 'ct-subnet', label: 'Subnet', build: (x, y) => [{ type: 'rectangle', x, y, width: 220, height: 160, strokeColor: '#1971c2', backgroundColor: '#e7f5ff', fillStyle: 'solid', label: { text: 'Public subnet', verticalAlign: 'top' } }] },
    ],
  },
]

export const iconDataURL = (key: string) => `data:image/svg+xml;base64,${btoa(ICONS[key])}`
