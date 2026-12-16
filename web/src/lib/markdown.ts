import DOMPurify from 'dompurify'
import { Marked } from 'marked'

// One configured instance: GitHub-flavoured Markdown, line breaks as typed.
const marked = new Marked({ gfm: true, breaks: true })

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

marked.use({
  renderer: {
    code({ text, lang }) {
      // URI-encoded: DOMPurify (SAFE_FOR_XML) drops attributes containing "-->", which is every mermaid arrow.
      if (lang === 'mermaid') return `<div class="mermaid-src" data-src="${encodeURIComponent(text)}"><pre>${esc(text)}</pre></div>`
      return `<pre><code${lang ? ` class="language-${esc(lang)}"` : ''}>${esc(text)}</code></pre>`
    },
  },
  extensions: [{
    name: 'wiki',
    level: 'inline',
    start: (src: string) => src.indexOf('[['),
    tokenizer(src: string) {
      const m = /^\[\[([^[\]|\n]{1,200})(?:\|([^[\]\n]{0,200}))?\]\]/.exec(src)
      if (!m || !m[1].trim()) return undefined
      return { type: 'wiki', raw: m[0], target: m[1].trim(), alias: (m[2] ?? '').trim() }
    },
    renderer(token) {
      const { target, alias } = token as unknown as { target: string; alias: string }
      const low = target.toLowerCase()
      if (low.startsWith('ticket:')) {
        const id = target.slice(7).trim()
        return `<a class="mention" href="/tickets/${encodeURIComponent(id)}">${esc(alias || `Ticket #${id}`)}</a>`
      }
      if (low.startsWith('drawing:')) {
        const id = encodeURIComponent(target.slice(8).trim())
        return `<a class="drawing-embed" href="/canvas/${id}" title="Open drawing"><img src="/api/drawings/${id}/thumbnail" alt="${esc(alias || `Drawing ${id}`)}" loading="lazy"></a>`
      }
      if (low.startsWith('user:')) {
        return `<span class="mention">@${esc(alias || 'someone')}</span>`
      }
      // [[issue:WD-3]] is the older spelling; pages written with it keep working.
      if (low.startsWith('task:') || low.startsWith('issue:')) {
        const key = target.slice(target.indexOf(':') + 1).trim().toUpperCase()
        return `<a class="mention" href="/go/issue/${encodeURIComponent(key)}">${esc(alias || key)}</a>`
      }
      return `<a class="wiki" data-title="${esc(target)}" href="/kb/w/${encodeURIComponent(target)}">${esc(alias || target)}</a>`
    },
  }],
})

export function renderMarkdown(md: string, missing: string[] = []): string {
  const html = marked.parse(md, { async: false }) as string
  const clean = DOMPurify.sanitize(html, {
    ADD_ATTR: ['data-title', 'data-src', 'target'],
    FORBID_TAGS: ['style', 'form'],
  })
  if (!missing.length) return clean
  // Mark links to pages that do not exist yet (rendered red, click creates).
  const set = new Set(missing.map((m) => m.toLowerCase()))
  const div = document.createElement('div')
  div.innerHTML = clean
  div.querySelectorAll<HTMLAnchorElement>('a.wiki').forEach((a) => {
    if (set.has((a.dataset.title ?? '').toLowerCase())) a.classList.add('missing')
  })
  return div.innerHTML
}

// Toggle the n-th task checkbox ("- [ ]" / "- [x]") in the source, skipping code fences.
export function toggleTask(md: string, index: number): string {
  const lines = md.split('\n')
  let fence = false
  let n = -1
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) { fence = !fence; continue }
    if (fence) continue
    const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\].*)$/.exec(lines[i])
    if (m && ++n === index) {
      lines[i] = m[1] + (m[2] === ' ' ? 'x' : ' ') + m[3]
      break
    }
  }
  return lines.join('\n')
}

let mermaidLoad: Promise<typeof import('mermaid').default> | null = null

// Render ```mermaid blocks inside el; the library (~1 MB) loads only when needed.
export async function renderMermaid(el: HTMLElement) {
  const blocks = el.querySelectorAll<HTMLElement>('.mermaid-src:not([data-done])')
  if (!blocks.length) return
  mermaidLoad ??= import('mermaid').then((m) => {
    m.default.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'default' })
    return m.default
  })
  const mermaid = await mermaidLoad
  for (const b of blocks) {
    b.dataset.done = '1'
    try {
      const { svg } = await mermaid.render(`m${Math.random().toString(36).slice(2)}`, decodeURIComponent(b.dataset.src ?? ''))
      b.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['foreignObject'] })
    } catch (e) {
      b.innerHTML = `<pre class="mermaid-error">Diagram error: ${esc(String((e as Error).message ?? e)).slice(0, 300)}</pre>`
    }
  }
}
