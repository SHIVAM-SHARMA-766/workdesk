import { BarChart3, BookOpen, Home, KanbanSquare, PenTool, Settings, Ticket, Users } from 'lucide-react'

import { useAccess } from '../lib/access'
import type { Module, Permission } from '../lib/types'

type NavItem = { to: string; label: string; short: string; icon: typeof Home; module?: Module; needs?: Permission }

// Helpdesk first: the daily queue, the people it is for, the answers, the
// numbers. Boards and the optional modules (Canvas) follow.
export const NAV: NavItem[] = [
  { to: '/', label: 'Home', short: 'Home', icon: Home },
  { to: '/tickets', label: 'Tickets', short: 'Tickets', icon: Ticket, module: 'tickets' },
  { to: '/contacts', label: 'Contacts', short: 'Contacts', icon: Users, module: 'contacts' },
  { to: '/kb', label: 'Knowledge base', short: 'Knowledge', icon: BookOpen, module: 'kb' },
  { to: '/reports', label: 'Reports', short: 'Reports', icon: BarChart3, module: 'tickets', needs: 'reports' },
  { to: '/boards', label: 'Boards', short: 'Boards', icon: KanbanSquare, module: 'boards' },
  { to: '/canvas', label: 'Canvas', short: 'Canvas', icon: PenTool, module: 'canvas' },
  { to: '/settings', label: 'Settings', short: 'Settings', icon: Settings },
]

// The menu for the signed-in person: modules they cannot open are left out.
export function useNav() {
  const { can, allows } = useAccess()
  const nav = NAV.filter((n) => (!n.module || can(n.module)) && (!n.needs || allows(n.needs)))
  // The phone's bottom bar: Home, Tickets, Contacts, then Notifications and
  // More (the full menu), which the shell adds.
  const mobile = nav.filter((n) => ['/', '/tickets', '/contacts'].includes(n.to))
  return { nav, mobile }
}
