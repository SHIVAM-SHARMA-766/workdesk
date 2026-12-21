export type AuthState = 'anonymous' | 'mfa_required' | 'mfa_setup_required' | 'ok' | 'ip_blocked'

export type Role = 'owner' | 'admin' | 'agent' | 'viewer'
export type Module = 'tickets' | 'boards' | 'kb' | 'canvas' | 'contacts' | 'journal'

// What a role may do beyond opening modules (auth/roles.go).
export type Permission =
  | 'reply' | 'merge' | 'export' | 'reports' | 'publish' | 'delete_tickets' | 'delete_tasks' | 'delete_articles' | 'delete_contacts'
  | 'manage_templates' | 'manage_scenarios' | 'manage_rules' | 'manage_notices' | 'manage_clients' | 'manage_fields' | 'manage_sla'
  | 'manage_tags' | 'manage_boards' | 'purge_tickets'

export interface CustomRole {
  id: number
  name: string
  description: string
  base: 'agent' | 'viewer'
  permissions: Permission[]
  updated_at: string
  people: { id: number; name: string; status: string }[]
}

export interface Agent {
  id: number
  email: string
  name: string
  role: Role
  role_id: number | null // custom role; role is then its base
  role_name: string
  modules: Module[]
  status: 'invited' | 'active' | 'deactivated'
  totp_enabled: boolean
  last_login_at: string | null
  invited_by: string | null
  invite_sent_at: string | null
  invite_expires_at: string | null
  created_at: string
  scopes: Scopes
  notify_email: boolean
  away: boolean
  away_until: string | null
  away_note: string
}

// Modules narrowed to some items: ticket project, board or space ids.
// A module left out is unrestricted.
export type Scopes = Partial<Record<'tickets' | 'boards' | 'kb', number[]>>

export interface InviteResult { agent: Agent; invite_url: string; mail_sent: boolean; mail_error?: string }

export interface Me {
  state: AuthState
  ip?: string // with ip_blocked: the address that is not allowed
  user?: { id: number; email: string; name: string; role: Role; role_id: number | null; role_name: string; permissions: Permission[]; modules: Module[]; totp_enabled: boolean; scopes: Scopes; notify_email: boolean; away: boolean; away_until: string | null; away_note: string; signature: string }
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
  actor_id?: number | null
  actor_name?: string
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
  agent_signatures: boolean
  enabled: boolean
  ai_enabled: boolean
  import_days: number
  last_sync_at: string | null
  last_error: string
  sent_folder: string
  project_id: number | null
  created_at: string
  // Other addresses that deliver here; their tickets are answered from them.
  aliases: MailboxAlias[]
  routing: Routing
  // How it signs in: an app password, or its Google / Microsoft account (OAuth).
  auth_method: MailboxAuth
}

export type MailboxAuth = 'password' | 'google' | 'microsoft'
export interface OAuthApp { provider: 'google' | 'microsoft'; client_id: string; tenant: string; configured: boolean; updated_at: string; mailboxes: number }

export interface MailboxAlias { id?: number; email: string; display_name: string; project_id: number | null; routing: Routing }

// Where new tickets of an address go besides its client. assign: '' not set
// (an alias: as the mailbox) · 'none' · 'u<id>' a person · 't<id>' a team in turn.
export interface Routing { group_id: number | null; priority: '' | Priority; assign: string; tag_ids: number[] }

export type TicketStatus = 'new' | 'open' | 'pending' | 'snoozed' | 'resolved' | 'closed' | 'spam'
export type Priority = 'low' | 'normal' | 'high' | 'urgent'

export interface TagRef { id: number; name: string; color: string }

// A ticket the same email opened in another mailbox.
export interface TicketCopy { ticket_id: number; mailbox_id: number; mailbox_email: string; status: string; status_name: string; assignee_name: string; archived: boolean }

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
  project_id: number | null
  project_key: string
  project_name: string
  project_color: string
  group_id: number | null
  group_name: string
  group_color: string
  category: string // Gmail tab; '' = Primary
  assignee_id: number | null
  assignee_name: string
  fields: Record<string, unknown>
  resolution_due: string | null
  sla_policy_id: number | null
  sla_policy_name: string
  first_response: boolean
  first_responded_at: string | null
  sla_paused: boolean
  response_breached: boolean
  resolution_breached: boolean
  merged_into_id: number | null // merged tickets are closed and point here
  merged_at: string | null
  cc_emails: string[] // copied on every reply
  present?: Present[] // teammates on it right now (list rows)
  copies?: TicketCopy[] // the same email's tickets in other mailboxes (list rows)
  // A custom status: it behaves like `status` (open or pending).
  status_id: number | null
  status_name: string
  status_color: string
  company_id: number | null
  company_name: string
  // In Trash since deleted_at (by deleted_by); deleted for good at purge_at.
  deleted_at: string | null
  deleted_by: string
  purge_at: string | null
  // The date someone set for it to be done by (not an SLA target).
  due_at: string | null
  // How it reached us: an email in, an email an agent sent first, or logged by hand.
  source: TicketSource
  // The mailbox alias its mail goes out from; '' = the mailbox's own address.
  reply_from: string
  // In the Archive since archived_at, by archived_by ('' when automatic).
  archived_at: string | null
  archived_by: string
}

export type TicketSource = 'email' | 'outbound' | 'phone' | 'chat' | 'in_person' | 'other'

// An admin's own status (Settings → Statuses).
export interface CustomStatus { id: number; name: string; base: 'open' | 'pending'; color: string; sla: 'base' | 'pause' | 'run'; position: number; tickets: number }

// Someone else on a ticket right now (collision detection).
export interface Present { user_id: number; name: string; state: 'viewing' | 'replying' | 'noting' | 'forwarding'; since: string }

// Someone work can be assigned to (GET /api/agents, as any signed-in person sees it).
export interface Teammate { id: number; name: string; email: string; label?: string; role: Role; status?: string; away?: boolean; away_until?: string | null; away_note?: string }

export interface Team {
  id: number; name: string; description: string; color: string; lead_id: number | null
  members: number[]; project_ids: number[]; group_ids: number[]; auto_assign: boolean
  available: number; open_tickets: number; unassigned: number
}
export interface TeamRef { id: number; name: string; color: string }
// app/email: the workspace default; locked: the same for everyone.
export interface NotifyEvent { key: string; label: string; hint: string; app: boolean; email: boolean; app_locked: boolean; email_locked: boolean }
export interface NotifyRule extends NotifyEvent { builtin: { app: boolean; email: boolean }; own: string[] }
export type NotifyPrefs = Record<string, { app: boolean; email: boolean }>

export interface AppNotification {
  id: number
  kind: string
  title: string
  body: string
  href: string
  actor: string
  read_at: string | null
  created_at: string
}

export interface TicketGroup {
  id: number
  project_id: number
  name: string
  color: string
  description: string
  position: number
  auto_resolve_days: number | null
  open: number
  total: number
}

export interface ProjectCount {
  project_id: number
  key: string
  name: string
  color: string
  open: number
  ungrouped: number
  mailboxes: number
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
  bcc: Address[] // sent from workdesk; the other recipients never saw these
  subject: string
  text: string
  html: string
  has_remote_images: boolean
  images_loaded: boolean
  auto_submitted: boolean
  sent_at: string
  attachments: Attachment[]
  also_in?: string[] // other mailboxes of ours the same email reached (merged tickets)
  author_name: string
  author_id: number | null // the teammate who wrote it (none for customer mail)
  from_issue_id: number | null
  from_issue_key: string
  from_issue_url: string
  // '' mail or note · 'notice' an automatic customer email · 'bounce' a delivery failure
  // · 'forward' sent on to someone else · 'forward_reply' their answer
  // · 'logged' what the customer asked on a call or visit, written down by an agent
  kind: '' | 'notice' | 'bounce' | 'forward' | 'forward_reply' | 'logged'
  bounce?: { recipients: string[]; status: string; reason: string; permanent: boolean }
  merged_from_id: number | null // the ticket it was in before a merge
}

export interface BouncedAddress { email: string; reason: string; status: string; bounces: number; last_at: string; ticket_id: number | null }

export interface TicketDetail { ticket: Ticket; messages: Message[]; unsubscribe: '' | 'one-click' | 'email' | 'link'; bounced: BouncedAddress[]; teams: TeamRef[]; watchers: Watcher[]; copies: TicketCopy[] }
// Someone told about a ticket's replies, notes, status and owner changes.
export interface Watcher { id: number; name: string; email: string; added_by: string; created_at: string }

export type NoticeEvent = 'ack' | 'resolved' | 'closed'
export interface MailboxNotice { mailbox_id: number; email: string; name: string; mode: 'default' | 'custom' | 'off'; subject: string; body: string }
export interface NoticeTemplate {
  event: NoticeEvent; label: string; enabled: boolean; subject: string; body: string
  mailboxes: MailboxNotice[]; sent_30d: number; updated_at: string
}

export interface ReplyTemplate { id: number; name: string; body: string; folder: string; created_at: string; updated_at: string }

export type EmailCondField = 'from' | 'to' | 'subject' | 'body' | 'mailbox' | 'category'
export type TicketCondField = 'status' | 'priority' | 'project' | 'group' | 'assignee' | 'team' | 'tag' | 'field' | 'requester' | 'subject'
export type TimeCondField = 'created_hours' | 'status_hours' | 'customer_reply_hours' | 'agent_reply_hours' | 'response_overdue_hours' | 'resolution_overdue_hours' | 'resolution_due_hours'
export type TextOp = 'contains' | 'not_contains' | 'contains_any' | 'equals' | 'starts_with' | 'ends_with'
export interface RuleCondition { field: EmailCondField | TicketCondField | TimeCondField; op: TextOp | 'is' | 'is_not' | 'gt' | 'lt'; value: string }
export type RuleActionType = 'set_group' | 'set_group_by_name' | 'set_project' | 'add_tag' | 'remove_tag' | 'set_priority' | 'set_status' | 'mark_read'
  | 'assign' | 'unassign' | 'assign_round_robin' | 'assign_team' | 'set_field' | 'notify' | 'add_note' | 'email_requester'
export interface RuleAction { type: RuleActionType; value: string; text?: string }
export type RuleTrigger = 'email' | 'update' | 'time'
export type RuleEventType = 'status' | 'priority' | 'assignee' | 'group' | 'project' | 'tag_added' | 'note_added' | 'agent_replied' | 'customer_replied'
export interface RuleEvent { type: RuleEventType; from?: string; to?: string }
export interface Rule {
  id: number
  name: string
  enabled: boolean
  position: number
  mailbox_id: number | null
  match_any: boolean
  trigger: RuleTrigger
  events: RuleEvent[]
  performer: 'any' | 'agent' | 'customer' | 'system'
  conditions: RuleCondition[]
  actions: RuleAction[]
  stop: boolean
  hits: number
  last_hit_at: string | null
}
export interface Scenario {
  id: number; name: string; description: string; actions: RuleAction[]
  shared: boolean; mine: boolean; can_edit: boolean; uses: number; last_used_at: string | null; updated_at: string
}
export interface SavedView {
  id: number; name: string; params: Record<string, string>; position: number; count: number
  // Sharing: only the owner, everyone, or chosen teams. Counts are the viewer's own.
  owner_id: number; owner_name: string; visibility: 'me' | 'everyone' | 'teams'; team_ids: number[]
  mine: boolean; can_edit: boolean
}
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
  column_name: string
  column_step: number // place among the columns of its category, from 0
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
  assignee_id: number | null
  assignee_name: string
  story_points: number | null
  reporter_id: number | null
  reporter_name: string
  // The epic it belongs to (a subtask shows its parent's).
  epic_id: number | null
  epic_key: string
  epic_title: string
  // Epics only: progress of the issues in it.
  epic_total: number
  epic_done: number
  epic_points: number
  epic_points_done: number
}

export interface EpicRef { id: number; key: string; title: string; done: boolean }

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

export interface Board { project: Project; columns: BoardColumn[]; issues: Issue[]; sprints: Sprint[]; sprint: string; epics: EpicRef[] }

export interface ChecklistItem { id: number; text: string; done: boolean; position: number }
export interface IssueComment { id: number; body: string; created_at: string; updated_at: string; author_name: string; author_id: number | null }
export interface IssueAttachment {
  id: number
  filename: string
  content_type: string
  size: number
  uploaded_by: number | null
  uploader_name: string
  created_at: string
  url: string
}
export interface IssueDetail {
  issue: Issue
  project: Project
  parent: Issue | null
  subtasks: Issue[]
  checklist: ChecklistItem[]
  comments: IssueComment[]
  columns: BoardColumn[]
  sprints: Sprint[]
  epics: EpicRef[]
  epic_issues: Issue[]
  attachments: IssueAttachment[]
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

export interface KBSpace { id: number; key: string; name: string; color: string; kind: 'normal' | 'journal' | 'inbox'; position: number; pages: number; description: string; drafts: number }
export interface KBTreeNode { id: number; parent_id: number | null; title: string; position: number; daily_date: string | null; updated_at: string; draft: boolean; public: boolean }
export interface KBArticleRef { id: number; title: string; space_id: number; updated_at: string; draft: boolean }
export interface KBCategory extends KBSpace { published: number; articles: KBArticleRef[] }
export interface KBOverview { categories: KBCategory[]; drafts: KBArticleRef[]; recent: KBArticleRef[] }
export interface KBPage {
  id: number
  space_id: number
  parent_id: number | null
  title: string
  body: string
  position: number
  daily_date: string | null
  source_url: string
  version: number
  created_at: string
  updated_at: string
  published_at: string | null
}
export interface PageRef { id: number; title: string; space_id: number }
export interface KBPageDetail {
  page: KBPage
  space: KBSpace
  path: PageRef[]
  children: PageRef[]
  backlinks: PageRef[]
  missing: string[]
  resolved: Record<string, number>
  public: PublicArticle | null
}
// An article's public copy; stale when the article changed since.
export interface PublicArticle { url: string; title: string; version: number; stale: boolean; public_at: string; updated_at: string; views: number; last_viewed_at: string | null }
export interface KBTemplate { key: string; name: string; description: string; body: string; group: 'help' | 'team' }
export interface KBVersion { id: number; version: number; title: string; body?: string; created_at: string; updated_at: string }
export interface ShareLink { id: number; page_id: number; url?: string; expires_at: string; revoked_at: string | null; views: number; last_viewed_at: string | null; created_at: string }
export interface SearchResult { type: 'ticket' | 'issue' | 'page' | 'drawing' | 'contact' | 'company'; id: number; title: string; snippet: string; href: string; ref?: string; meta?: string; done?: boolean; status?: string; status_name?: string; at?: string }

export interface DrawingPageMeta { id: number; name: string; position: number; version: number; updated_at: string }
export interface Drawing {
  id: number
  title: string
  mode: 'sketch' | 'clean'
  has_thumb: boolean
  first_page_id: number
  empty: boolean // the first page has no shapes
  thumb_stale: boolean // the picture is missing or older than the first page
  created_at: string
  updated_at: string
  page_count: number
  pages?: DrawingPageMeta[]
}
export interface DrawingPage extends DrawingPageMeta { drawing_id: number; scene: { elements: unknown[]; appState: Record<string, unknown> } }
export interface DrawingVersion { id: number; version: number; created_at: string; updated_at: string; elements: number; scene?: DrawingPage['scene'] }

export interface Company { id: number; name: string; domain: string; domains: string[]; linked?: number; website: string; location: string; notes: string; notes_updated_at: string | null; notes_updated_by: string; contacts: number; tickets: number; open_tickets: number; last_activity: string | null; created_at: string; updated_at: string }
export interface Contact {
  id: number; company_id: number | null; company_name: string; name: string; emails: string[]; title: string; phone: string
  linkedin: string; source: string; notes: string; notes_updated_at: string | null; notes_updated_by: string; created_at: string; updated_at: string; last_contact: string | null; tickets: number
}
export interface ContactDetail { contact: Contact }
export interface MailItem {
  message_id: number; ticket_id: number; ticket_subject: string; ticket_status: TicketStatus; direction: 'in' | 'out'; subject: string; snippet: string
  from_name: string; from_email: string; to: { name: string; email: string }[]; mailbox: string; sent_at: string
}
export interface HistoryItem { kind: 'note' | 'call' | 'meeting' | 'message' | 'email_in' | 'email_out'; at: string; id: number; editable: boolean; body?: string; by?: string; edited?: string; mail?: MailItem }
export interface HistoryPage {
  items: HistoryItem[]; next?: string; logged: number; emails: string[]
  mail: { received: number; sent: number; tickets: number; first: string | null; last: string | null }
}
export interface CompanyDetail { company: Company; contacts: Contact[] }
export interface CalEvent { uid: string; kind: 'due'; title: string; start: string; end: string; all_day: boolean; where?: string; href: string }

// The emails of the tickets linked to a task (its "Ticket thread" tab).
export interface TaskThread {
  tickets: Ticket[]
  items: { id: number; ticket_id: number; direction: 'in' | 'out' | 'note'; from_name: string; from_email: string; author_name: string; subject: string; text: string; sent_at: string }[]
}

export type FieldKind = 'text' | 'paragraph' | 'number' | 'date' | 'checkbox' | 'dropdown' | 'multi'
export interface FieldChoice { id: string; label: string }
// A ticket field from Settings → Ticket fields (the built-in Type or custom).
export interface TicketField {
  id: number
  system_key: string
  label: string
  kind: FieldKind
  choices: FieldChoice[]
  help: string
  required_on_resolve: boolean
  in_filters: boolean
  project_ids: number[] | null
  position: number
  archived: boolean
  used: number
  created_at: string
}

export interface SlaTarget { first: number; next: number; resolve: number; business: boolean }
export interface SlaEscalation { after: number; users: number[] }
export interface SlaPolicy {
  id: number
  name: string
  description: string
  position: number
  active: boolean
  is_default: boolean
  calendar_id: number
  project_ids: number[] | null
  group_ids: number[] | null
  type_ids: string[] | null
  targets: Record<'urgent' | 'high' | 'normal' | 'low', SlaTarget>
  pause_on_waiting: boolean
  remind_before: number
  escalations: { response: SlaEscalation[]; resolution: SlaEscalation[] }
  open_tickets: number
  updated_at: string
}
export interface DaySpan { open: boolean; start: number; end: number }
export interface BusinessCalendar {
  id: number
  name: string
  time_zone: string
  all_day: boolean
  week: DaySpan[] // Sunday first
  holidays: { date: string; name: string }[]
  is_default: boolean
  policies: number
}
