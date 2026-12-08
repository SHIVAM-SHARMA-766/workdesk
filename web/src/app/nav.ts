import { BookOpen, Home, Inbox, KanbanSquare, PenTool, Settings, Users } from 'lucide-react'

export const NAV = [
  { to: '/', label: 'My Day', short: 'Today', icon: Home },
  { to: '/inbox', label: 'Inbox', short: 'Inbox', icon: Inbox },
  { to: '/boards', label: 'Boards', short: 'Boards', icon: KanbanSquare },
  { to: '/kb', label: 'Knowledge', short: 'Notes', icon: BookOpen },
  { to: '/canvas', label: 'Canvas', short: 'Canvas', icon: PenTool },
  { to: '/contacts', label: 'Contacts', short: 'People', icon: Users },
  { to: '/settings', label: 'Settings', short: 'Settings', icon: Settings },
] as const

// The five destinations on the phone's bottom bar; the rest live in the menu.
export const MOBILE_TABS = NAV.filter((n) => ['/', '/inbox', '/boards', '/kb', '/contacts'].includes(n.to))
