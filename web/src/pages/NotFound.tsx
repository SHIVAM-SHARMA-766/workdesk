import { Compass } from 'lucide-react'
import { Link } from 'react-router-dom'

export function NotFound() {
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <Compass className="text-zinc-300" size={40} />
      <h1 className="mt-3 text-lg font-semibold">Page not found</h1>
      <p className="mt-1 text-sm text-zinc-500">The link may be old, or the item was deleted.</p>
      <Link to="/" className="btn-primary mt-4">Go to My Day</Link>
    </div>
  )
}
