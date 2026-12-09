import { BarChart3, BookOpen, Home, KanbanSquare, PenTool, Settings, Ticket, Users } from 'lucide-react'

import { useAccess } from '../lib/access'
import type { Module } from '../lib/types'

type NavItem = { to: string; label: string; short: string; icon: typeof Home; module?: Module }

export const NAV: NavItem[] = [
  { to: '/', label: 'My Day', short: 'Today', icon: Home },
  { to: '/tickets', label: 'Tickets', short: 'Tickets', icon: Ticket, module: 'tickets' },
  { to: '/reports', label: 'Reports', short: 'Reports', icon: BarChart3, module: 'tickets' },
  { to: '/boards', label: 'Boards', short: 'Boards', icon: KanbanSquare, module: 'boards' },
  { to: '/kb', label: 'Knowledge', short: 'Notes', icon: BookOpen, module: 'kb' },
  { to: '/canvas', label: 'Canvas', short: 'Canvas', icon: PenTool, module: 'canvas' },
  { to: '/contacts', label: 'Contacts', short: 'People', icon: Users, module: 'contacts' },
  { to: '/settings', label: 'Settings', short: 'Settings', icon: Settings },
]

// The menu for the signed-in person: modules they cannot open are left out.
export function useNav() {
  const { can } = useAccess()
  const nav = NAV.filter((n) => !n.module || can(n.module))
  // Up to five destinations on the phone's bottom bar; the rest live in the menu.
  const mobile = nav.filter((n) => ['/', '/tickets', '/boards', '/kb', '/contacts', '/settings'].includes(n.to)).slice(0, 5)
  return { nav, mobile }
}
