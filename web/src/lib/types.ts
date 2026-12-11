export type AuthState = 'anonymous' | 'mfa_required' | 'mfa_setup_required' | 'ok'

export type Role = 'owner' | 'admin' | 'agent' | 'viewer'
export type Module = 'tickets' | 'boards' | 'kb' | 'canvas' | 'contacts' | 'journal'

export interface Agent {
  id: number
  email: string
  name: string
  role: Role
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
  user?: { id: number; email: string; name: string; role: Role; modules: Module[]; totp_enabled: boolean; scopes: Scopes; notify_email: boolean; away: boolean; away_until: string | null; away_note: string }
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
  enabled: boolean
  ai_enabled: boolean
  import_days: number
  last_sync_at: string | null
  last_error: string
  sent_folder: string
  project_id: number | null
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
  // A custom status: it behaves like `status` (open or pending).
  status_id: number | null
  status_name: string
  status_color: string
  company_id: number | null
  company_name: string
}

// An admin's own status (Settings → Statuses).
export interface CustomStatus { id: number; name: string; base: 'open' | 'pending'; color: string; sla: 'base' | 'pause' | 'run'; position: number; tickets: number }

// Someone else on a ticket right now (collision detection).
export interface Present { user_id: number; name: string; state: 'viewing' | 'replying' | 'noting' | 'forwarding'; since: string }

// Someone work can be assigned to (GET /api/agents, as any signed-in person sees it).
export interface Teammate { id: number; name: string; email: string; role: Role; status?: string; away?: boolean; away_until?: string | null; away_note?: string }

export interface Team {
  id: number; name: string; description: string; color: string; lead_id: number | null
  members: number[]; project_ids: number[]; group_ids: number[]
  available: number; open_tickets: number; unassigned: number
}
export interface TeamRef { id: number; name: string; color: string }
export interface NotifyEvent { key: string; label: string; hint: string }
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
  author_name: string
  author_id: number | null // the teammate who wrote it (none for customer mail)
  from_issue_id: number | null
  from_issue_key: string
  from_issue_url: string
  // '' mail or note · 'notice' an automatic customer email · 'bounce' a delivery failure
  // · 'forward' sent on to someone else · 'forward_reply' their answer
  kind: '' | 'notice' | 'bounce' | 'forward' | 'forward_reply'
  bounce?: { recipients: string[]; status: string; reason: string; permanent: boolean }
  merged_from_id: number | null // the ticket it was in before a merge
}

export interface BouncedAddress { email: string; reason: string; status: string; bounces: number; last_at: string; ticket_id: number | null }

export interface TicketDetail { ticket: Ticket; messages: Message[]; unsubscribe: '' | 'one-click' | 'email' | 'link'; bounced: BouncedAddress[]; teams: TeamRef[]; watchers: Watcher[] }
// Someone told about a ticket's replies, notes, status and owner changes.
export interface Watcher { id: number; name: string; email: string; added_by: string; created_at: string }

export type NoticeEvent = 'ack' | 'resolved' | 'closed'
export interface MailboxNotice { mailbox_id: number; email: string; name: string; mode: 'default' | 'custom' | 'off'; subject: string; body: string }
export interface NoticeTemplate {
  event: NoticeEvent; label: string; enabled: boolean; subject: string; body: string
  mailboxes: MailboxNotice[]; sent_30d: number; updated_at: string
}

export interface ReplyTemplate { id: number; name: string; body: string; created_at: string; updated_at: string }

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

export interface KBSpace { id: number; key: string; name: string; color: string; kind: 'normal' | 'journal' | 'inbox'; position: number; pages: number }
export interface KBTreeNode { id: number; parent_id: number | null; title: string; position: number; daily_date: string | null; updated_at: string }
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
}
export interface KBTemplate { key: string; name: string; description: string; body: string }
export interface KBVersion { id: number; version: number; title: string; body?: string; created_at: string; updated_at: string }
export interface ShareLink { id: number; page_id: number; url?: string; expires_at: string; revoked_at: string | null; views: number; last_viewed_at: string | null; created_at: string }
export interface SearchResult { type: 'ticket' | 'issue' | 'page' | 'drawing' | 'contact' | 'company' | 'application' | 'question'; id: number; title: string; snippet: string; href: string }

export interface DrawingPageMeta { id: number; name: string; position: number; version: number; updated_at: string }
export interface Drawing {
  id: number
  title: string
  mode: 'sketch' | 'clean'
  has_thumb: boolean
  created_at: string
  updated_at: string
  page_count: number
  pages?: DrawingPageMeta[]
}
export interface DrawingPage extends DrawingPageMeta { drawing_id: number; scene: { elements: unknown[]; appState: Record<string, unknown> } }
export interface DrawingVersion { id: number; version: number; created_at: string; updated_at: string; elements: number; scene?: DrawingPage['scene'] }

export type AppStatus = 'wishlist' | 'applied' | 'screening' | 'interviewing' | 'offer' | 'accepted' | 'rejected' | 'withdrawn'
export interface Company { id: number; name: string; domain: string; domains: string[]; linked?: number; website: string; location: string; notes: string; contacts: number; applications: number; created_at: string; updated_at: string }
export interface Contact {
  id: number; company_id: number | null; company_name: string; name: string; emails: string[]; title: string; phone: string
  linkedin: string; source: string; notes: string; created_at: string; updated_at: string; last_contact: string | null
}
export interface TimelineItem { kind: 'note' | 'call' | 'meeting' | 'message' | 'email_in' | 'email_out' | 'round'; at: string; title: string; body: string; href?: string; ref_id?: number; editable: boolean }
export interface AppCard {
  id: number; company_id: number; company_name: string; role: string; status: AppStatus; position: number; location: string; source: string
  recruiter_name: string; applied_at: string | null; follow_up_at: string | null; next_round_at: string | null; next_round_name: string
  rounds: number; has_offer: boolean; updated_at: string
}
export interface Round {
  id: number; application_id: number; name: string; kind: string; scheduled_at: string | null; duration_min: number
  location: string; interviewers: string; outcome: 'pending' | 'passed' | 'failed' | 'cancelled'; feedback: string
}
export interface Offer {
  application_id: number; currency: string; base: number; variable: number; joining_bonus: number; equity: string; work_mode: 'onsite' | 'hybrid' | 'remote'
  location: string; notice_period: string; joining_date: string | null; deadline: string | null; notes: string; updated_at: string
  first_year: number; company_name?: string; role?: string; status?: AppStatus
}
export interface Question {
  id: number; company_id: number | null; company_name: string; application_id: number | null; round_id: number | null
  topic: string; question: string; my_answer: string; better_answer: string; confidence: number; updated_at: string
}
export interface ApplicationFull extends AppCard {
  url: string; jd_text: string; salary_range: string; recruiter_contact_id: number | null; resume_name: string; notes: string; closed_at: string | null
}
export interface AppDetail { application: ApplicationFull; rounds: Round[]; offer: Offer | null; questions: Question[]; timeline: TimelineItem[] }
export interface ContactDetail { contact: Contact; timeline: TimelineItem[]; applications: AppCard[] }
export interface CompanyDetail { company: Company; contacts: Contact[]; applications: AppCard[]; timeline: TimelineItem[]; questions: number }
export interface CalEvent { uid: string; kind: 'interview' | 'follow_up' | 'due' | 'offer_deadline'; title: string; start: string; end: string; all_day: boolean; where?: string; href: string }

// The emails of the tickets linked to a task (its "Ticket thread" tab).
export interface TaskThread {
  tickets: { id: number; subject: string; status: TicketStatus }[]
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
