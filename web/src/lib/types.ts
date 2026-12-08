export type AuthState = 'anonymous' | 'mfa_required' | 'mfa_setup_required' | 'ok'

export interface Me {
  state: AuthState
  user?: { id: number; email: string; totp_enabled: boolean }
  recovery_codes_remaining?: number
}

export interface Tag {
  id: number
  name: string
  color: string
  created_at: string
}

export interface ActivityEvent {
  id: number
  entity_type: string
  entity_id: number
  action: string
  data: Record<string, unknown>
  ip?: string
  at: string
}

export interface Mailbox {
  id: number
  email: string
  display_name: string
  color: string
  imap_host: string
  imap_port: number
  smtp_host: string
  smtp_port: number
  username: string
  signature: string
  enabled: boolean
  ai_enabled: boolean
  import_days: number
  last_sync_at: string | null
  last_error: string
  sent_folder: string
  created_at: string
}

export type TicketStatus = 'new' | 'open' | 'pending' | 'snoozed' | 'resolved' | 'closed' | 'spam'
export type Priority = 'low' | 'normal' | 'high' | 'urgent'

export interface TagRef { id: number; name: string; color: string }

export interface Ticket {
  id: number
  mailbox_id: number
  mailbox_email: string
  mailbox_color: string
  subject: string
  requester_email: string
  requester_name: string
  status: TicketStatus
  priority: Priority
  snoozed_until: string | null
  follow_up_at: string | null
  sla_due_at: string | null
  unread: boolean
  automated: boolean
  message_count: number
  last_message_at: string
  created_at: string
  snippet: string
  tags: TagRef[]
}

export interface Address { name: string; email: string }

export interface Attachment {
  id: number
  filename: string
  content_type: string
  content_id: string
  inline: boolean
  size: number
}

export interface Message {
  id: number
  ticket_id: number
  direction: 'in' | 'out' | 'note'
  from_email: string
  from_name: string
  to: Address[]
  cc: Address[]
  subject: string
  text: string
  html: string
  has_remote_images: boolean
  images_loaded: boolean
  auto_submitted: boolean
  sent_at: string
  attachments: Attachment[]
}

export interface TicketDetail { ticket: Ticket; messages: Message[] }

export interface ReplyTemplate { id: number; name: string; body: string; created_at: string; updated_at: string }

export interface RuleCondition { field: 'from' | 'to' | 'subject' | 'body' | 'mailbox'; op: 'contains' | 'not_contains' | 'equals' | 'starts_with' | 'ends_with'; value: string }
export interface RuleAction { type: 'add_tag' | 'set_priority' | 'set_status' | 'mark_read'; value: string }
export interface Rule {
  id: number
  name: string
  enabled: boolean
  position: number
  mailbox_id: number | null
  conditions: RuleCondition[]
  actions: RuleAction[]
  stop: boolean
  hits: number
  last_hit_at: string | null
}
export interface SavedView { id: number; name: string; params: Record<string, string>; position: number }
export interface Upload { id: number; filename: string; content_type: string; size: number }

export interface Project {
  id: number
  key: string
  name: string
  description: string
  color: string
  archived: boolean
  created_at: string
  open_issues: number
}

export type ColumnCategory = 'todo' | 'doing' | 'done'
export interface BoardColumn {
  id: number
  project_id: number
  name: string
  category: ColumnCategory
  position: number
  wip_limit: number | null
  count?: number
  wip_exceeded?: boolean
}

export type IssueType = 'task' | 'bug' | 'story' | 'epic' | 'chore'
export interface Issue {
  id: number
  project_id: number
  key: string
  number: number
  parent_id: number | null
  type: IssueType
  title: string
  description: string
  column_id: number
  column_category: ColumnCategory
  position: number
  priority: Priority
  due_date: string | null
  estimate_hours: number | null
  sprint_id: number | null
  completed_at: string | null
  created_at: string
  updated_at: string
  subtask_count: number
  subtasks_done: number
  checklist_total: number
  checklist_done: number
  tags: TagRef[]
}

export interface Sprint {
  id: number
  project_id: number
  name: string
  goal: string
  starts_on: string | null
  ends_on: string | null
  state: 'planned' | 'active' | 'closed'
  total: number
  done: number
}

export interface Board { project: Project; columns: BoardColumn[]; issues: Issue[]; sprints: Sprint[]; sprint: string }

export interface ChecklistItem { id: number; text: string; done: boolean; position: number }
export interface IssueComment { id: number; body: string; created_at: string }
export interface IssueDetail {
  issue: Issue
  parent: Issue | null
  subtasks: Issue[]
  checklist: ChecklistItem[]
  comments: IssueComment[]
  columns: BoardColumn[]
  sprints: Sprint[]
}

export interface TimeEntry {
  id: number
  entity_type: 'ticket' | 'issue'
  entity_id: number
  started_at: string
  ended_at: string | null
  minutes: number
  note: string
  label?: string
  link?: string
}

export interface LinkItem { id: number; kind: string; type: string; entity_id: number; label: string; href: string; created_at: string }
