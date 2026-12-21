import { useMe } from '../auth/useMe'
import type { Module, Permission, Role } from './types'

export const MODULES: { key: Module; label: string; hint: string }[] = [
  { key: 'tickets', label: 'Tickets', hint: 'Mail, tickets, views and replies' },
  { key: 'boards', label: 'Boards', hint: 'Tasks, epics and sprints' },
  { key: 'kb', label: 'Knowledge', hint: 'Pages, runbooks and articles' },
  { key: 'canvas', label: 'Canvas', hint: 'Diagrams and whiteboards' },
  { key: 'contacts', label: 'Contacts', hint: 'People and companies' },
  { key: 'journal', label: 'Journal', hint: 'Private daily log in Knowledge' },
]

export const ROLES: { key: Exclude<Role, 'owner'>; label: string; hint: string }[] = [
  { key: 'admin', label: 'Admin', hint: 'Everything: agents, mailboxes, rules and settings. Sees every module.' },
  { key: 'agent', label: 'Agent', hint: 'Works in the modules you pick. Cannot change workspace settings.' },
  { key: 'viewer', label: 'Viewer', hint: 'Read-only in the modules you pick. Good for clients and auditors.' },
]

export const ROLE_LABEL: Record<Role, string> = { owner: 'Owner', admin: 'Admin', agent: 'Agent', viewer: 'Viewer' }

// A custom role shows under its own name.
export const roleLabel = (p: { role: Role; role_name?: string }) => p.role_name || ROLE_LABEL[p.role]

// What the signed-in person may do. Owners and admins see everything.
export function useAccess() {
  const { data } = useMe()
  const u = data?.user
  const isAdmin = u?.role === 'owner' || u?.role === 'admin'
  return {
    user: u,
    role: u?.role,
    isAdmin,
    readOnly: u?.role === 'viewer',
    // The server's list already gives admins everything the workspace has on.
    can: (m: Module) => !!u?.modules.includes(m),
    // What their role lets them do inside those modules (admins: everything).
    allows: (p: Permission) => !!u?.permissions.includes(p),
  }
}
