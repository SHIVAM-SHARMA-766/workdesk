import { Children, isValidElement, type ReactNode } from 'react'

// A wrapping line of facts separated by "·". Each item draws its dot in the
// space to its left; the row is pulled left by that space and clipped, so an
// item that wraps to a new line never starts with a dot.
export function Meta({ children, className = '' }: { children: ReactNode; className?: string }) {
  const items = Children.toArray(children).filter((c) => c !== '')
  return (
    <span className={`flex min-w-0 overflow-hidden ${className}`}>
      <span className="-ml-3 flex min-w-0 flex-wrap items-center">
        {items.map((c, i) => {
          // A MetaItem puts its classes on the item itself (dot included), so
          // e.g. a phone-only fact hides together with its dot.
          const own = isValidElement<{ className?: string; children?: ReactNode }>(c) && c.type === MetaItem
          return (
            <span key={i} className={`relative inline-flex min-w-0 items-center pl-3 before:absolute before:left-1 before:text-zinc-400 before:content-['·'] ${own ? c.props.className ?? '' : ''}`}>
              {own ? c.props.children : c}
            </span>
          )
        })}
      </span>
    </span>
  )
}

export function MetaItem({ children }: { className?: string; children: ReactNode }) {
  return <>{children}</>
}
