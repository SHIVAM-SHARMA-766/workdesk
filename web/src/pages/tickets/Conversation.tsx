import { Paperclip, StickyNote } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { bytes, fullTime, initials } from '../../lib/format'
import type { Message } from '../../lib/types'

// Conversation pieces shared by the ticket page: message cards, the
// sandboxed email frame. The reply editor lives in Composer.tsx.

export function snoozeOptions() {
  const now = new Date()
  const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x }
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const nextMon = new Date(now); nextMon.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7))
  return [
    { label: 'In 3 hours', at: new Date(now.getTime() + 3 * 3600_000) },
    { label: 'Tomorrow 9 AM', at: at(tomorrow, 9) },
    { label: 'In 3 days', at: at(new Date(now.getTime() + 3 * 86400_000), 9) },
    { label: 'Next Monday 9 AM', at: at(nextMon, 9) },
  ]
}

export function MessageCard({ m }: { m: Message }) {
  return m.direction === 'note' ? <NoteCard m={m} /> : <MailCard m={m} />
}

function NoteCard({ m }: { m: Message }) {
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
        <StickyNote size={12} />Internal note · {fullTime(m.sent_at)}
      </p>
      <p className="whitespace-pre-wrap">{m.text}</p>
    </div>
  )
}

function MailCard({ m }: { m: Message }) {
  const out = m.direction === 'out'
  const files = m.attachments.filter((a) => !a.inline)
  return (
    <div className={`card overflow-hidden ${out ? 'border-brand-200 md:ml-10 dark:border-brand-500/30' : 'md:mr-10'}`}>
      <div className="flex items-start gap-3 border-b border-zinc-100 px-4 py-2.5 dark:border-zinc-800">
        <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${out ? 'bg-brand-600 text-white' : 'bg-zinc-200 dark:bg-zinc-700'}`}>
          {initials(m.from_name, m.from_email)}
        </span>
        <div className="min-w-0 flex-1 text-sm">
          <div className="flex items-baseline gap-2">
            <span className="truncate font-medium" title={m.from_email}>{m.from_name || m.from_email}</span>
            {m.auto_submitted && <span className="shrink-0 rounded bg-zinc-100 px-1.5 text-[10px] text-zinc-500 dark:bg-zinc-800">automated</span>}
            <time className="ml-auto shrink-0 text-xs text-zinc-500" dateTime={m.sent_at} title={fullTime(m.sent_at)}>{fullTime(m.sent_at)}</time>
          </div>
          <p className="truncate text-xs text-zinc-500" title={[...m.to, ...m.cc].map((a) => a.email).join(', ')}>
            to {m.to.map((a) => a.email).join(', ')}{m.cc.length > 0 && ` · cc ${m.cc.map((a) => a.email).join(', ')}`}
          </p>
        </div>
      </div>
      {m.html ? <MailFrame html={m.html} /> : <p className="whitespace-pre-wrap px-4 py-3 text-sm">{m.text}</p>}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-zinc-100 px-4 py-2.5 dark:border-zinc-800">
          {files.map((a) => (
            <a key={a.id} href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer"
              className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
              <Paperclip size={12} />{a.filename || 'attachment'} <span className="text-zinc-400">{bytes(a.size)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

// Email HTML renders in a sandboxed iframe: no scripts, no access to the app,
// links open in a new tab. The parent CSP still applies, so remote content stays blocked.
function MailFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
    html{overflow-x:hidden} body{margin:0;padding:12px 16px;font:14px/1.5 system-ui,sans-serif;color:#18181b;background:#fff;overflow-wrap:break-word;word-break:normal}
    img{max-width:100%;height:auto} img[data-remote-src]{display:none} table{max-width:100%}
    blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:2px solid #d4d4d8;color:#52525b}
  </style></head><body>${html}</body></html>`
  // Newsletters are usually fixed 600px tables; scale them down to the pane
  // instead of clipping the right side.
  // Zoom is recomputed only when the frame width changes or content (images)
  // arrives; every other call just updates the height. Recomputing on each
  // resize let wide newsletters ping-pong between two zoom levels forever.
  const lastAvail = useRef(0)
  const measure = (force = false) => {
    const f = ref.current
    const doc = f?.contentDocument
    const b = doc?.body
    if (!f || !doc || !b) return
    const avail = f.clientWidth
    if (force || avail !== lastAvail.current) {
      lastAvail.current = avail
      b.style.zoom = '1' // measured and set in one task: observers only see the result
      const natural = doc.documentElement.scrollWidth
      b.style.zoom = natural > avail + 2 ? String(Math.max(avail / natural, 0.5)) : '1'
    }
    const z = Number(b.style.zoom) || 1
    setHeight(Math.min(Math.max(Math.ceil(b.scrollHeight * z) + 8, 60), 60000))
  }
  useEffect(() => {
    const f = ref.current
    if (!f) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(f)
    return () => ro.disconnect()
  })
  // Images and web fonts arrive after "load" and grow the content: watch the
  // body itself and every image so the frame never cuts the email short.
  const onLoad = () => {
    measure(true)
    const d = ref.current?.contentDocument
    if (!d?.body) return
    new ResizeObserver(() => measure()).observe(d.body)
    const again = () => measure(true)
    d.querySelectorAll('img').forEach((img) => { if (!img.complete) { img.addEventListener('load', again); img.addEventListener('error', again) } })
    setTimeout(again, 1500)
  }
  return (
    <iframe ref={ref} title="Message" srcDoc={doc} onLoad={onLoad} style={{ height }}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" className="block w-full border-0 bg-white" />
  )
}

