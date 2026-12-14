import { useQuery } from '@tanstack/react-query'
import { get } from '../lib/api'

export interface Branding { org_name: string; logo: string }

// The company name and logo (public: the sign-in page shows them too).
export function useBranding() {
  return useQuery({ queryKey: ['branding'], queryFn: () => get<Branding>('/api/branding'), staleTime: 300_000 })
}

export const logoURL = (id: string) => `/api/branding/logo?v=${encodeURIComponent(id)}`

// The company logo, or workdesk's mark when none is set.
export function BrandMark({ className = 'h-7 w-7' }: { className?: string }) {
  const b = useBranding()
  const logo = b.data?.logo
  if (logo) return <img src={logoURL(logo)} alt="" className={`${className} shrink-0 rounded object-contain`} />
  return <img src="/favicon.svg" alt="" className={`${className} shrink-0`} />
}
