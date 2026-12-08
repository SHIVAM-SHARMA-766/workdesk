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
