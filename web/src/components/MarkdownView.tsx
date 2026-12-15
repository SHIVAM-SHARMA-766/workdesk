import { X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { renderMarkdown, renderMermaid } from '../lib/markdown'

// Renders sanitised Markdown. In-app links navigate without a reload; task
// checkboxes call onToggleTask(index) when provided.
export function MarkdownView({ source, missing, onToggleTask, className = '' }: {
  source: string
  missing?: string[]
  onToggleTask?: (index: number) => void
  className?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const nav = useNavigate()
  const html = useMemo(() => renderMarkdown(source, missing), [source, missing])
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null)
  useEffect(() => {
    if (!zoom) return
    // Captured and marked used, so Esc closes the picture and not what is behind it.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setZoom(null) } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [zoom])

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb, i) => {
      cb.disabled = !onToggleTask
      cb.dataset.task = String(i)
    })
    el.querySelectorAll<HTMLImageElement>('img').forEach((img) => {
      img.loading = 'lazy'
      img.decoding = 'async'
      if (!img.closest('a')) img.classList.add('zoomable')
    })
    renderMermaid(el)
  }, [html, onToggleTask])

  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement
    if (t instanceof HTMLInputElement && t.type === 'checkbox' && onToggleTask) {
      e.preventDefault()
      onToggleTask(Number(t.dataset.task))
      return
    }
    if (t instanceof HTMLImageElement && !t.closest('a')) {
      setZoom({ src: t.currentSrc || t.src, alt: t.alt })
      return
    }
    const a = t.closest('a')
    if (!a) return
    const href = a.getAttribute('href') ?? ''
    if (href.startsWith('/') && !href.startsWith('//') && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      nav(href)
    } else if (/^https?:/.test(href)) {
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
    }
  }

  return (
    <>
      <div ref={ref} className={`prose-wd ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
      {zoom && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label={zoom.alt || 'Image'}
          onClick={() => setZoom(null)}>
          <img src={zoom.src} alt={zoom.alt} className="max-h-full max-w-full rounded-lg object-contain shadow-2xl" />
          {zoom.alt && <p className="absolute bottom-4 left-1/2 max-w-[90vw] -translate-x-1/2 truncate rounded-full bg-black/60 px-3 py-1 text-xs text-white">{zoom.alt}</p>}
          <button className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Close"><X size={18} /></button>
        </div>
      )}
    </>
  )
}
