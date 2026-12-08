import { useEffect, useMemo, useRef } from 'react'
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

  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.querySelectorAll<HTMLInputElement>('input[type=checkbox]').forEach((cb, i) => {
      cb.disabled = !onToggleTask
      cb.dataset.task = String(i)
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

  return <div ref={ref} className={`prose-wd ${className}`} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
