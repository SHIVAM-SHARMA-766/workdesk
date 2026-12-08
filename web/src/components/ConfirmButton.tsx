import { useEffect, useState, type ReactNode } from 'react'

// Two-step action without a popup: the first click arms the button (it turns
// red and says what will happen), the second click runs it. Disarms itself
// after a few seconds or when focus leaves.
export function ConfirmButton({ onConfirm, children, confirmLabel = 'Click again to confirm', className = 'btn-ghost', disabled, title, ariaLabel }: {
  onConfirm: () => void
  children: ReactNode
  confirmLabel?: string
  className?: string
  disabled?: boolean
  title?: string
  ariaLabel?: string
}) {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])
  return (
    <button type="button" disabled={disabled} title={armed ? undefined : title} aria-label={armed ? confirmLabel : ariaLabel}
      className={armed ? 'btn bg-red-600 py-1 text-white hover:bg-red-700' : className}
      onBlur={() => setArmed(false)}
      onClick={(e) => { e.stopPropagation(); if (armed) { setArmed(false); onConfirm() } else setArmed(true) }}>
      {armed ? confirmLabel : children}
    </button>
  )
}
