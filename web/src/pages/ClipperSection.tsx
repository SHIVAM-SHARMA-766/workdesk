import { Scissors } from 'lucide-react'
import { useEffect, useRef } from 'react'

// A bookmarklet that opens /kb/clip with the current page's URL, title and
// selected text. The href is set through the DOM because React refuses to
// render javascript: URLs (correctly: they are an XSS vector in user content).
export function ClipperSection() {
  const ref = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    const origin = window.location.origin
    const js = `(function(){var s=String(window.getSelection()).slice(0,8000);window.open('${origin}/kb/clip?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)+'&sel='+encodeURIComponent(s),'wdclip','width=640,height=640');})()`
    ref.current?.setAttribute('href', 'javascript:' + js)
  }, [])
  return (
    <section className="card p-6">
      <h2 className="font-semibold">Web clipper</h2>
      <p className="mt-1 text-sm text-zinc-500">
        Drag this button to your browser's bookmarks bar. On any page, select some text (optional) and click it to save the link and selection to <b>Knowledge → Clipped</b>.
      </p>
      <a ref={ref} onClick={(e) => e.preventDefault()} draggable
        className="btn-primary mt-4 inline-flex cursor-grab" title="Drag me to the bookmarks bar">
        <Scissors size={14} />Clip to workdesk
      </a>
    </section>
  )
}
