import { useQuery } from '@tanstack/react-query'
import { Scissors } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import { get } from '../../lib/api'
import { useAccess } from '../../lib/access'

// A bookmarklet that opens /kb/clip with the current page's URL, title and
// selected text. The href is set through the DOM because React refuses to
// render javascript: URLs (correctly: they are an XSS vector in user content).
export function ClipperSection() {
  const ref = useRef<HTMLAnchorElement>(null)
  const { isAdmin } = useAccess()
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<{ clipper_enabled: boolean }>('/api/settings') })
  const off = st.data?.clipper_enabled === false
  useEffect(() => {
    if (off) return
    const origin = window.location.origin
    const js = `(function(){var s=String(window.getSelection()).slice(0,8000);window.open('${origin}/kb/clip?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)+'&sel='+encodeURIComponent(s),'wdclip','width=640,height=640');})()`
    ref.current?.setAttribute('href', 'javascript:' + js)
  }, [off])
  if (off) return (
    <section className="card p-6 text-sm text-zinc-600">
      The web clipper is switched off for this workspace.{' '}
      {isAdmin ? <>Turn it on in <Link className="text-brand-600 hover:underline" to="/settings/organisation">Organisation → Modules</Link>.</> : 'Ask an admin to turn it on.'}
    </section>
  )
  return (
    <section className="card p-6">
      <p className="text-sm text-zinc-500">
        Drag this button to your browser's bookmarks bar. On any page, select some text if you want to keep it, then click the button. The clip is in <b>Knowledge → Clipped</b>.
      </p>
      <a ref={ref} onClick={(e) => e.preventDefault()} draggable
        className="btn-primary mt-4 inline-flex cursor-grab" title="Drag me to the bookmarks bar">
        <Scissors size={14} />Clip to workdesk
      </a>
    </section>
  )
}
