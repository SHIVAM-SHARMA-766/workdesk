import { BookOpen, Home, KanbanSquare, PenTool, Settings, Ticket, Users } from 'lucide-react'

export const NAV = [
  { to: '/', label: 'My Day', short: 'Today', icon: Home },
  { to: '/tickets', label: 'Tickets', short: 'Tickets', icon: Ticket },
  { to: '/boards', label: 'Boards', short: 'Boards', icon: KanbanSquare },
  { to: '/kb', label: 'Knowledge', short: 'Notes', icon: BookOpen },
  { to: '/canvas', label: 'Canvas', short: 'Canvas', icon: PenTool },
  { to: '/contacts', label: 'Contacts', short: 'People', icon: Users },
  { to: '/settings', label: 'Settings', short: 'Settings', icon: Settings },
] as const

// The five destinations on the phone's bottom bar; the rest live in the menu.
export const MOBILE_TABS = NAV.filter((n) => ['/', '/tickets', '/boards', '/kb', '/contacts'].includes(n.to))
