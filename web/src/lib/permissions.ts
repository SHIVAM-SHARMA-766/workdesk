import type { Module, Permission } from './types'

export interface PermissionInfo {
  key: Permission
  label: string
  hint?: string
  module?: Module // needs this module
  manage?: boolean // a setting admins change otherwise; off unless a role adds it
  read?: boolean // makes sense for a read-only role too
  whole?: boolean // works on every client or board, so it is off for someone limited to some
}

// The same list as auth/roles.go, with words for people.
export const PERMISSIONS: PermissionInfo[] = [
  { key: 'reply', module: 'tickets', label: 'Reply to customers', hint: 'Reply, forward and start tickets by email. Without it they can still add notes.' },
  { key: 'merge', module: 'tickets', label: 'Merge tickets' },
  { key: 'delete_tickets', module: 'tickets', label: 'Delete tickets', hint: 'Moves them to Trash for 30 days.' },
  { key: 'export', module: 'tickets', read: true, label: 'Download tickets as CSV' },
  { key: 'reports', module: 'tickets', read: true, label: 'See reports' },
  { key: 'delete_tasks', module: 'boards', label: 'Delete board tasks' },
  { key: 'publish', module: 'kb', label: 'Share articles outside', hint: 'Make them public on the help centre and create share links.' },
  { key: 'delete_articles', module: 'kb', label: 'Delete articles and categories' },
  { key: 'delete_contacts', module: 'contacts', label: 'Delete people and companies' },

  { key: 'manage_rules', module: 'tickets', manage: true, whole: true, label: 'Automation rules', hint: 'A rule can also email customers.' },
  { key: 'manage_templates', module: 'tickets', manage: true, whole: true, label: 'Reply templates' },
  { key: 'manage_scenarios', module: 'tickets', manage: true, whole: true, label: 'Shared scenarios', hint: 'Everyone can make their own without this.' },
  { key: 'manage_notices', module: 'tickets', manage: true, whole: true, label: 'Customer notifications', hint: 'The automatic emails customers get.' },
  { key: 'manage_clients', module: 'tickets', manage: true, whole: true, label: 'Clients and groups' },
  { key: 'manage_fields', module: 'tickets', manage: true, whole: true, label: 'Ticket fields and statuses' },
  { key: 'manage_sla', module: 'tickets', manage: true, whole: true, label: 'SLA policies and business hours' },
  { key: 'purge_tickets', module: 'tickets', manage: true, label: 'Delete tickets forever', hint: 'Empty the Trash. This cannot be undone.' },
  { key: 'manage_boards', module: 'boards', manage: true, whole: true, label: 'Boards and their columns', hint: 'Make boards, rename and archive them, change columns.' },
  { key: 'manage_tags', manage: true, label: 'Rename and delete tags', hint: 'Everyone can add a tag while working.' },
]

export const WORK = PERMISSIONS.filter((p) => !p.manage)
export const MANAGE = PERMISSIONS.filter((p) => p.manage)
export const permissionLabel = (k: Permission) => PERMISSIONS.find((p) => p.key === k)?.label ?? k

// What someone starts with before a role changes it.
export const defaultPermissions = (base: 'agent' | 'viewer'): Permission[] => WORK.filter((p) => base === 'agent' || p.read).map((p) => p.key)

// One line on what a role takes away and adds, against its base.
export function roleSummary(base: 'agent' | 'viewer', permissions: Permission[]): { cannot: string[]; can: string[] } {
  return {
    cannot: defaultPermissions(base).filter((k) => !permissions.includes(k)).map(permissionLabel),
    can: MANAGE.filter((p) => permissions.includes(p.key)).map((p) => p.label),
  }
}
