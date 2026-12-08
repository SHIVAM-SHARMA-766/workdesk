import { BookOpen, Home, Inbox, KanbanSquare, PenTool, Settings, Users } from 'lucide-react'

export const NAV = [
  { to: '/', label: 'My Day', icon: Home, phase: null },
  { to: '/inbox', label: 'Inbox', icon: Inbox, phase: null },
  { to: '/boards', label: 'Boards', icon: KanbanSquare, phase: null },
  { to: '/kb', label: 'Knowledge', icon: BookOpen, phase: null },
  { to: '/canvas', label: 'Canvas', icon: PenTool, phase: null },
  { to: '/contacts', label: 'Contacts', icon: Users, phase: null },
  { to: '/settings', label: 'Settings', icon: Settings, phase: null },
] as const
