import { CircleHelp } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

// A "?" next to a label that keeps help text out of the way. Hover or focus
// shows it; a tap pins it (phones, or to click a link inside); Esc or a tap
// elsewhere closes it. The bubble spans the nearest positioned parent (give the
// field `relative`), so it never runs out of a narrow side panel.
export function HelpTip({ label, children }: { label: string; children: ReactNode }) {
  const [pinned, setPinned] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!pinned) return
    const away = (e: PointerEvent) => { if (e.target instanceof Node && !box.current?.contains(e.target)) setPinned(false) }
    // Esc closes the tip only: caught first so the page's own Esc (back to the list) does not run.
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); setPinned(false); const f = document.activeElement; if (f instanceof HTMLElement && box.current?.contains(f)) f.blur() } }
    document.addEventListener('pointerdown', away)
    window.addEventListener('keydown', esc, true)
    return () => { document.removeEventListener('pointerdown', away); window.removeEventListener('keydown', esc, true) }
  }, [pinned])
  return (
    <span ref={box} className="group/help inline-flex">
      <button type="button" aria-label={`About ${label.toLowerCase()}`} aria-expanded={pinned} onClick={(e) => { e.preventDefault(); setPinned((p) => !p) }}
        className={`rounded-full p-px font-normal transition-colors hover:text-zinc-700 focus-visible:text-brand-600 focus-visible:outline-none ${pinned ? 'text-brand-600' : 'text-zinc-400'}`}>
        <CircleHelp size={13} />
      </button>
      <span role="tooltip" data-help={label}
        className={`absolute inset-x-0 top-6 z-30 rounded-md bg-zinc-900 px-2.5 py-2 text-xs font-normal normal-case leading-snug tracking-normal text-zinc-100 shadow-lg [&_a]:font-medium [&_a]:text-brand-300 [&_a]:underline ${pinned ? 'block' : 'hidden group-hover/help:block group-focus-within/help:block'}`}>
        {children}
      </span>
    </span>
  )
}

// The head of a block in a side panel: title, an optional count, a "?" and one
// action on the right. Put it inside a `relative` block so the help spans it.
export function SectionHead({ title, count, help, action }: { title: string; count?: ReactNode; help?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mb-1.5 flex min-h-6 items-center gap-1">
      <span className="label mb-0 flex items-center gap-1">{title}{count != null && count !== '' && <span className="rounded-full bg-zinc-100 px-1.5 text-[11px] font-medium tabular-nums text-zinc-600">{count}</span>}</span>
      {help && <HelpTip label={title}>{help}</HelpTip>}
      <span className="ml-auto" />
      {action}
    </div>
  )
}
