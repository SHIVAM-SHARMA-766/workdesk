import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

// What a list or page shows when it has nothing: an icon, what is missing, a
// line on what would fill it, and one thing to do. Two cases, always told
// apart: nothing exists yet (offer to make the first one, unless a create
// button is already on screen) and nothing matches a search or filter (offer
// to clear it). Small blocks inside a form or panel use a plain line instead.
export function Empty({ icon: Icon, title, children, action, extra, card = true, good }: {
  icon: LucideIcon
  title: ReactNode
  children?: ReactNode
  action?: ReactNode
  extra?: ReactNode // starters to pick from, under the text
  card?: boolean // false when it already sits inside a card
  good?: boolean // empty is the goal here (everything handled)
}) {
  return (
    <div className={`${card ? 'card ' : ''}flex flex-col items-center px-6 py-10 text-center`} data-empty>
      <Icon size={28} className={good ? 'text-emerald-500' : 'text-zinc-300'} aria-hidden />
      <p className="mt-3 max-w-full break-words font-medium">{title}</p>
      {children && <p className="mt-1 max-w-md text-sm text-zinc-500">{children}</p>}
      {extra && <div className="mt-5 grid w-full max-w-2xl gap-2 text-left sm:grid-cols-2">{extra}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

// The button for the "nothing matches" case.
export const ClearButton = ({ onClick, children = 'Clear search' }: { onClick: () => void; children?: ReactNode }) =>
  <button type="button" className="btn-ghost border border-zinc-200" onClick={onClick}>{children}</button>
