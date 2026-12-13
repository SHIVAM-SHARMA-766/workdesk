import { useLayoutEffect, useRef } from 'react'

// useAutoGrow sizes a textarea to its content (and again when its width
// changes), so a wrapped title is never clipped or padded with empty lines.
export function useAutoGrow<T extends HTMLTextAreaElement>(value: string) {
  const ref = useRef<T>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px` }
    fit()
    let width = el.clientWidth
    // Only a width change re-wraps the text; our own height change must not loop.
    const ro = new ResizeObserver(() => { if (el.clientWidth !== width) { width = el.clientWidth; fit() } })
    ro.observe(el)
    return () => ro.disconnect()
  }, [value])
  return ref
}
