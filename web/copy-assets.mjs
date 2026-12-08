// Copies Excalidraw's fonts next to the SPA so they are served from our own
// origin (the CSP forbids the CDN Excalidraw would otherwise load them from).
import { cpSync, existsSync } from 'node:fs'
const src = 'node_modules/@excalidraw/excalidraw/dist/prod/fonts'
if (!existsSync(src)) throw new Error('excalidraw fonts not found; run npm ci')
cpSync(src, 'public/fonts', { recursive: true })
