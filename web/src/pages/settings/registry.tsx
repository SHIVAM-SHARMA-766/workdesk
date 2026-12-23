import { useQuery } from '@tanstack/react-query'
import {
  Archive, BellRing, Building2, CalendarClock, CircleUser, ClipboardList, Clock, Gauge, FolderKanban, Info, Keyboard, KanbanSquare, KeySquare, LockKeyhole, Mail, MailCheck, MessageSquareText, Scissors, ScrollText, ShieldCheck, ShieldOff, Tags, UsersRound, Wand2, Workflow,
  type LucideIcon,
  Globe, KeyRound, Webhook,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useMe } from '../../auth/useMe'
import { get } from '../../lib/api'
import { FeedPanel } from './FeedPanel'
import { AboutSection, ShortcutsSection, useVersion } from './ExtraSections'
import { AuditLog } from './AuditLog'
import { DataExport } from './DataExport'
import { StatusesList } from './statuses/StatusesList'
import { ClipperSection } from './ClipperSection'
import { IpAccess } from './IpAccess'
import { TokensList } from './tokens/TokensList'
import { WebhooksList } from './webhooks/WebhooksList'
import { ArchiveSection } from './ArchiveSection'
import { SpamSection } from './SpamSection'
import { HelpCentreSection } from './HelpCentreSection'
import { MailboxesSection } from './MailboxesSection'
import { ClientsList } from './clients/ClientsList'
import { RulesList } from './rules/RulesList'
import { ScenariosList } from './scenarios/ScenariosList'
import { SecuritySection } from './SecuritySection'
import { TagsSection } from './TagsSection'
import { TemplatesSection } from './TemplatesSection'
import { AgentsList } from './team/AgentsList'
import { FieldsList } from './fields/FieldsList'
import { NoticesList } from './notices/NoticesList'
import type { NoticeTemplate, Permission } from '../../lib/types'
import { PoliciesList } from './sla/PoliciesList'
import { BusinessHoursList } from './sla/BusinessHours'
import { OrganisationSection, ProfileSection } from './team/OrgSections'
import { NotifyDefaults } from './team/NotifyDefaults'
import { TeamsList } from './team/TeamsList'
import { RolesList, useRoles } from './team/RolesList'
import { useAccess } from '../../lib/access'
import { useTeams } from '../../lib/team'

// Status line on a settings card. `ok` drives the "configured" tick and the
// "x of y configured" count of its group; `warn` flags something to fix.
export interface Status { text: string; ok?: boolean; warn?: boolean }

export interface SettingItem {
  key: string
  title: string
  desc: string // one line, shown on the card and in search
  // A page explains each thing once: `about` says what the setting is, `help`
  // holds only how-to and tips that neither `about` nor the page itself says
  // (e2e/settings.cjs checks this).
  about?: ReactNode
  help?: { title: string; points: ReactNode[] }
  icon: LucideIcon
  keywords?: string
  element?: () => ReactNode
  href?: string // lives elsewhere in the app
  admin?: boolean // overrides the group's flag (agents run scenarios, read About)
  or?: Permission // in an admin group: also open to a role with this permission
}

// personal groups are reached from the account menu under your name, not the
// hub; their pages still open, search and link like any other setting.
export interface SettingGroup { key: string; title: string; desc: string; icon: LucideIcon; items: SettingItem[]; admin?: boolean; personal?: boolean }

// Four areas, in the order a new workspace is set up: how mail comes in,
// how tickets are worked, who works them, and the workspace itself. Your own
// account lives in the menu under your name (personal: not on the hub).
export const GROUPS: SettingGroup[] = [
  {
    key: 'channels', title: 'Channels', desc: 'Where tickets come from and what customers receive', icon: Mail, admin: true,
    items: [
      {
        key: 'mailboxes', help: { title: 'Connecting a mailbox', points: [<>Simplest: an app password. Google Account → Security → App passwords (needs 2-Step Verification).</>, <>Or sign in with the Google or Microsoft account: set up your own app once under Sign-in apps. Microsoft 365 needs this; it no longer takes passwords.</>, <>Pick the client its mail goes to. Change it any time; tickets you have not moved go along.</>, <>Aliases: other addresses that land in it, each answered from its own address.</>] }, title: 'Mailboxes', icon: Mail, keywords: 'gmail imap smtp app password oauth google microsoft outlook office 365 sign in alias sla signature sync email account',
        desc: 'Connect Gmail accounts; each one feeds a client',
        about: 'Gmail accounts whose mail becomes tickets. Mail stays in Gmail and is never marked read; workdesk keeps a copy for search.',
        element: () => <MailboxesSection />,
      },
      {
        key: 'customer-notifications', or: 'manage_notices', title: 'Customer notifications', icon: MailCheck, keywords: 'auto acknowledgement auto reply autoresponder email template resolved closed notify customer bounce',
        desc: 'Automatic emails to customers: acknowledgement, resolved, closed',
        about: 'Emails customers get without anyone writing them. Each mailbox can use the default wording, its own, or none.',
        help: { title: 'Good automatic emails', points: [<>Keep them short: say you received it, give the ticket number, set expectations.</>, <>Give a client’s mailbox its own wording when they expect their name or terms.</>, <>Bounced addresses, spam and automated mail never get these emails.</>, <>They do not stop the SLA clock: only a real reply counts.</>] },
        element: () => <NoticesList />,
      },
    ],
  },
  {
    key: 'workflow', title: 'Ticket workflow', desc: 'How tickets are sorted, tracked, timed and answered', icon: Workflow, admin: true,
    items: [
      {
        key: 'projects', or: 'manage_clients', help: { title: 'How routing works', points: [<>New mail becomes a ticket in its mailbox’s default client. One client is enough for most teams.</>, <>Rules can move it into a group, or another client, as it arrives.</>, <>Anything no rule matched stays “Ungrouped”: sort those by hand or add a rule.</>, <>Boards are separate. Any ticket can still become a board task from its page.</>] }, title: 'Clients & groups', icon: FolderKanban, keywords: 'client project group queue routing github security team',
        desc: 'Where tickets live: clients, and groups inside each one',
        about: 'A client keeps one customer’s or department’s tickets apart. Groups sort the tickets inside it: Billing, Security, Bugs.',
        element: () => <ClientsList />,
      },
      {
        key: 'ticket-statuses', or: 'manage_fields', title: 'Statuses', icon: Tags, keywords: 'custom status workflow in progress on hold waiting vendor third party sla pause stage',
        desc: 'Your own steps of the ticket workflow',
        about: 'Add statuses for the steps your team really has, like In progress, On hold or Waiting on vendor. Each behaves like Open or Waiting on them, and can pause the SLA or keep it running.',
        help: { title: 'Good statuses', points: [<>Add one only when it changes what someone does next; tags cover the rest.</>, <>“Behaves like” decides which views show it and what a customer reply does.</>, <>Use <b>SLA paused</b> for waiting you are not accountable for, <b>keeps running</b> for waiting you are.</>, <>Deleting one puts its tickets back on the built-in status.</>] },
        element: () => <StatusesList />,
      },
      {
        key: 'ticket-fields', or: 'manage_fields', title: 'Ticket fields', icon: ClipboardList, keywords: 'custom fields type dropdown form properties environment required category',
        desc: 'Type and your own fields on every ticket',
        about: 'Fields agents fill in on a ticket: the built-in Type and your own (dropdowns, text, dates, checkboxes…). You can filter tickets and write rules by them.',
        help: { title: 'Good fields', points: [<>Prefer dropdowns: they filter and report cleanly; free text does not.</>, <>Mark a field <b>Required when resolving</b> when a ticket is not done without it.</>, <>Limit a field to some clients when only one needs it.</>, <>Renaming a choice keeps it on tickets; removing one clears it.</>, <>Archive a field you no longer use: its values stay and it can come back.</>] },
        element: () => <FieldsList />,
      },
      {
        key: 'archive', title: 'Archive', icon: Archive, keywords: 'archive old closed resolved tickets auto archive clean up declutter retention unarchive',
        desc: 'Put old resolved and closed tickets away on their own',
        about: 'Archived tickets leave the ticket lists and counts but stay in reports, search and contact history. They are read only until someone unarchives them, and a new email from the customer brings one back.',
        help: { title: 'Choosing a delay', points: [<>Pick a delay longer than customers usually take to come back about the same problem.</>, <>Agents can archive a ticket by hand from its menu, or several from the list.</>] },
        element: () => <ArchiveSection />,
      },
      {
        key: 'spam', title: 'Spam', icon: ShieldOff, keywords: 'spam junk block blocked sender domain blacklist blocklist unwanted mail filter delete old spam',
        desc: 'Blocked senders, and when old spam goes to Trash',
        about: 'Gmail keeps most spam out of the inbox. What still gets through can be marked as spam on a ticket; block its sender there or here and their new mail goes straight to Spam.',
        help: { title: 'Blocking well', points: [<>Block the address for one pest; block the domain when a whole company sends junk.</>, <>Shared services such as gmail.com cannot be blocked whole, and neither can your own domain.</>, <>Blocked mail still arrives, in Spam, so nothing is lost if you block the wrong one.</>] },
        element: () => <SpamSection />,
      },
      {
        key: 'rules', or: 'manage_rules', help: { title: 'Writing good rules', points: [<>Put specific rules above broad ones.</>, <>Tick “Stop” on routing rules so a later, broader rule cannot override them.</>, <>Use “contains any of” with commas: github.com, gitlab.com.</>, <>Click Preview before saving to see which tickets match.</>, <>Scheduled rules act once per ticket, and again only after the ticket stopped matching.</>, <>Check the preview of a scheduled rule that emails customers: it acts on every match within 5 minutes.</>] }, title: 'Automation rules', icon: Workflow, keywords: 'automation filter triage priority status tag condition action trigger update scheduled time reminder escalate chase close',
        desc: 'On new email, on ticket updates and on a schedule',
        about: 'Work that happens by itself: sort and route new mail, react to changes on a ticket, chase quiet customers and close what is done.',
        element: () => <RulesList />,
      },
      {
        key: 'sla-policies', or: 'manage_sla', title: 'SLA policies', icon: Gauge, keywords: 'sla service level response resolution due overdue escalation reminder targets priority',
        desc: 'Response and resolution targets, reminders and escalation',
        about: 'How fast tickets must be answered and resolved, per priority, for each client or kind of ticket.',
        help: { title: 'Setting good targets', points: [<>Start with the default policy; add one per client only when a client has different terms.</>, <>Put narrow policies (one client, one type) above broad ones.</>, <>Use business hours for office-hours support and calendar hours for 24×7 promises.</>, <>Keep “Pause while waiting” on so time spent waiting on the customer does not count.</>, <>Add an escalation to a lead so missed targets never go unseen.</>] },
        element: () => <PoliciesList />,
      },
      {
        key: 'business-hours', or: 'manage_sla', title: 'Business hours', icon: Clock, keywords: 'working hours office time zone holidays calendar weekend sla',
        desc: 'Working days, hours and holidays for SLA clocks',
        about: 'When your team works. SLA clocks set to business hours run only inside these hours and skip the holidays.',
        element: () => <BusinessHoursList />,
      },
      {
        key: 'templates', or: 'manage_templates', help: { title: 'Good templates', points: [<>Add variables such as First name while writing one; each reply fills them in for its customer.</>, <>Keep one template per situation: confirm a slot, ask for details, close the loop.</>] }, title: 'Reply templates', icon: MessageSquareText, keywords: 'canned responses snippets macros reply',
        desc: 'Reusable replies you insert from the reply box',
        about: 'Replies you send often, ready to insert from the reply box on any ticket.',
        element: () => <TemplatesSection />,
      },
      {
        key: 'help-centre', title: 'Help centre', icon: Globe, keywords: 'public articles knowledge base help center faq self service portal website customers read share link',
        desc: 'Public knowledge articles for your customers',
        about: 'A small public site with the knowledge articles you choose, so customers can find answers themselves and agents can link to them in replies.',
        help: { title: 'Good public articles', points: [<>Start with the questions your tickets ask most.</>, <>Titles in the customer’s words are easier to find.</>, <>Edits stay with your team until someone presses <b>Update public page</b>.</>] },
        element: () => <HelpCentreSection />,
      },
      {
        key: 'scenarios', admin: false, title: 'Scenarios', icon: Wand2, keywords: 'scenario macro one click bulk actions escalate close shortcut',
        desc: 'Several ticket changes in one click',
        about: 'A scenario sets status, priority, group, agent, fields and tags, adds a note or notifies people, all in one click. Admins share scenarios with everyone; anyone can keep their own.',
        help: { title: 'Good scenarios', points: [<>Name it for the situation: “Escalate to L2”, not “Priority urgent + team”.</>, <>Use “Assign to: Me” so a shared scenario works for whoever runs it.</>, <>Placeholders like {'{{requester.first_name}}'} work in notes.</>] },
        element: () => <ScenariosList />,
      },
      {
        key: 'tags', or: 'manage_tags', help: { title: 'Tags vs groups', points: [<>A ticket lives in one group; it can carry many tags.</>, <>Use groups for where work belongs (GitHub, Security) and tags for cross-cutting labels (invoice, follow-up).</>] }, title: 'Tags', icon: Tags, keywords: 'labels colors categories',
        desc: 'Shared tags for tickets, tasks, pages, boards and contacts',
        about: 'One set of labels, shared by tickets, tasks, pages, boards and contacts.',
        element: () => <TagsSection />,
      },
    ],
  },
  {
    key: 'team', title: 'Team', desc: 'Who works here, in which teams, and what they did', icon: UsersRound, admin: true,
    items: [
      {
        key: 'agents', title: 'Agents', icon: UsersRound, keywords: 'users team people invite roles permissions access admin viewer deactivate members staff',
        desc: 'Invite people, set their role and the modules they can open',
        about: 'Everyone who signs in to this workdesk. Invite them by email and choose what each one can open and change. Two-factor sign-in is required for everyone.',
        help: { title: 'Roles at a glance', points: [<><b>Owner</b>: you. Everything, including other admins.</>, <><b>Admin</b>: agents, mailboxes, rules and every module.</>, <><b>Agent</b>: works in the modules you pick; no workspace settings.</>, <><b>Viewer</b>: read-only in the modules you pick — clients, auditors.</>, <>Deactivate someone who leaves: sign-in stops at once and their history stays.</>] },
        element: () => <AgentsList />,
      },
      {
        key: 'roles', title: 'Roles', icon: KeyRound, keywords: 'custom role permissions access rights allow deny l1 lead auditor restrict delete export',
        desc: 'What agents may do: make your own roles',
        about: 'A role says what someone may do; their modules and clients say where. Use the built-in ones, or make your own.',
        element: () => <RolesList />,
      },
      {
        key: 'teams', title: 'Teams', icon: UsersRound, keywords: 'agent groups l1 l2 soc devops queue round robin members lead cover availability',
        desc: 'Groups of agents, what they cover and who leads them',
        about: 'A team looks after some clients or groups: its members hear about new tickets there, and about replies on tickets nobody owns.',
        help: { title: 'Setting up teams', points: [<>Cover a whole client, or only some groups inside it.</>, <>Turn on <b>Share new tickets in turn</b> in a team to hand them out one by one; away members are skipped.</>, <>People can be on several teams.</>] },
        element: () => <TeamsList />,
      },
      {
        key: 'team-notifications', title: 'Team notifications', icon: BellRing, keywords: 'notification alerts bell email defaults lock mandatory everyone agents mention sla assigned noise',
        desc: 'What agents are told about, in-app and by email',
        about: 'Which events tell your team, in the bell and by email. “By default” leaves people free to choose otherwise in their profile; “always” decides it for everyone.',
        help: { title: 'Keeping it useful', points: [<>Fix only what nobody may miss, such as SLA escalations.</>, <>A new default reaches everyone who has not chosen differently.</>, <>When you lift an “always”, people get their earlier choice back.</>] },
        element: () => <NotifyDefaults />,
      },
      {
        key: 'ip-restrictions', title: 'IP restrictions', icon: LockKeyhole, keywords: 'ip allowlist whitelist network address range cidr vpn office block security access restrict',
        desc: 'Let your team in only from networks you trust',
        about: 'Limit the workspace to your office or VPN. It applies to everyone who signs in, admins too. The help centre, shared page links and calendar feeds stay open to your customers.',
        help: { title: 'Before you turn it on', points: [<>Use a fixed address: many home and mobile connections change theirs.</>, <>Add a second way in, such as a VPN, in case the office address changes.</>, <>If nobody can get in any more, run <code>sudo workdesk-admin ip-access off</code> on the server.</>] },
        element: () => <IpAccess />,
      },
      {
        key: 'audit-log', title: 'Audit log', icon: ScrollText, keywords: 'audit trail history who changed deleted security compliance sign-ins login ip export csv',
        desc: 'Who did what and when, across the whole workspace',
        about: 'Who changed what, when and from which IP address. Private journal pages stay private.',
        element: () => <AuditLog />,
      },
    ],
  },
  {
    key: 'workspace', title: 'Workspace', desc: 'Company details, extras and your data', icon: Building2, admin: true,
    items: [
      {
        key: 'organisation', title: 'Organisation', icon: Building2, keywords: 'company name logo brand primary mailbox system email invitations sender from name modules canvas journal clipper features date format locale time zone timezone numbers',
        desc: 'Company name, primary mailbox and workspace features',
        element: () => <OrganisationSection />,
      },
      {
        key: 'data-export', title: 'Data export', icon: Archive, keywords: 'export download backup zip json csv markdown all data leave migrate gdpr portability copy',
        desc: 'Download a copy of everything in the workspace',
        about: 'A copy of everything in the workspace, as one zip.',
        element: () => <DataExport />,
      },
      {
        key: 'webhooks', title: 'Webhooks', icon: Webhook, keywords: 'webhook integration n8n zapier make automation callback post json events notify external system slack hmac signature',
        desc: 'Tell other tools when tickets and contacts change',
        about: 'A webhook posts a signed JSON message to another tool, such as n8n, Zapier or your own service, each time a ticket, contact or company changes.',
        help: { title: 'Good to know', points: [<>Answer with any 2xx code within 10 seconds; do slow work after answering.</>, <>Requests may arrive more than once or out of order: use <code>delivery_id</code> and <code>occurred_at</code>.</>, <>Use <b>Send test</b> on a webhook’s page to check the receiver before relying on it.</>] },
        element: () => <WebhooksList />,
      },
      {
        key: 'calendar-feed', help: { title: 'Subscribing', points: [<>Create the link and copy it.</>, <>Paste it in Google Calendar → Other calendars → From URL.</>, <>Changes take a few hours to show: Google decides when it refreshes.</>, <>If the link leaks, make a new one.</>] }, title: 'Calendar feed', icon: CalendarClock, keywords: 'ics google calendar due dates tasks subscribe url',
        desc: 'Subscribe to task due dates in Google Calendar',
        about: 'A private link that shows your task due dates in Google Calendar, or any calendar that takes ICS links.',
        element: () => <FeedPanel />,
      },
      {
        key: 'clipper', title: 'Web clipper', icon: Scissors, keywords: 'bookmarklet clip save web page browser',
        desc: 'Save any web page and selection to Knowledge',
        element: () => <ClipperSection />,
      },
      {
        key: 'boards', or: 'manage_boards', title: 'Board settings', icon: KanbanSquare, keywords: 'columns wip sprint workflow project',
        desc: 'Columns, WIP limits and sprints live on each board', href: '/boards',
      },
      {
        key: 'about', admin: false, title: 'About', icon: Info, keywords: 'version backups health system',
        desc: 'Version, server health and backups',
        element: () => <AboutSection />,
      },
    ],
  },
  {
    key: 'account', title: 'Your account', desc: 'Profile, security and shortcuts', icon: CircleUser, personal: true,
    items: [
      {
        key: 'profile', title: 'Profile', icon: CircleUser, keywords: 'name me my account role access signature email signature',
        desc: 'Your name, email signature, role and what you can open',
        element: () => <ProfileSection />,
      },
      {
        key: 'security', help: { title: 'Staying safe', points: [<>Keep recovery codes somewhere offline; each works once.</>, <>Make new codes if fewer than three are left.</>, <>Sign out any device you don’t recognise, then ask an admin to reset your password.</>] }, title: 'Security', icon: ShieldCheck, keywords: '2fa totp recovery codes sessions devices sign out password',
        desc: 'Two-factor, recovery codes and signed-in devices',
        element: () => <SecuritySection />,
      },
      {
        key: 'api-tokens', title: 'API tokens', icon: KeySquare, keywords: 'api token rest bearer script integration automation developer key access curl json',
        desc: 'Let scripts and other tools work as you',
        about: 'A token lets a script or another tool use workdesk as you, with your role and clients. Make one per tool and revoke it when the tool goes.',
        help: { title: 'Keeping tokens safe', points: [<>Pick “Read only” unless the tool must change things.</>, <>Keep tokens out of code and chats; put them in the tool’s secret settings.</>, <>Give each tool an end date; make a new token when it comes.</>, <>IP restrictions apply to tokens too.</>] },
        element: () => <TokensList />,
      },
      {
        key: 'shortcuts', title: 'Keyboard shortcuts', icon: Keyboard, keywords: 'keys hotkeys',
        desc: 'Every shortcut in one place',
        element: () => <ShortcutsSection />,
      },
    ],
  },
]

export const ITEMS = GROUPS.flatMap((g) => g.items.map((i) => ({ ...i, group: g })))

// The settings the signed-in person may open: admin areas are hidden from
// agents and viewers (the API refuses them anyway).
export function useSettings() {
  const { isAdmin, allows } = useAccess()
  const items = ITEMS.filter((i) => isAdmin || !(i.admin ?? i.group.admin) || (i.or && allows(i.or)))
  const groups = GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => items.some((v) => v.key === i.key)) }))
    .filter((g) => g.items.length > 0)
  return {
    groups, items,
    hub: groups.filter((g) => !g.personal), // what the hub and its left nav list
    find: (key: string | undefined) => items.find((i) => i.key === key),
  }
}
export const findItem = (key: string | undefined) => ITEMS.find((i) => i.key === key)

// Recently opened settings, newest first, kept on this device.
const RECENT_KEY = 'wd.settings.recent'
export function recentKeys(): string[] {
  try { return (JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]).filter((k) => findItem(k)) } catch { return [] }
}
export function pushRecent(key: string) {
  localStorage.setItem(RECENT_KEY, JSON.stringify([key, ...recentKeys().filter((k) => k !== key)].slice(0, 4)))
}

const count = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

// Live status for every card. Each query shares its cache key with the page
// that edits the data, so the hub and the pages never disagree.
export function useStatuses(): Record<string, Status | undefined> {
  const { data: me } = useMe()
  const { isAdmin, allows } = useAccess()
  const version = useVersion()
  const agents = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: { status: string }[] }>('/api/agents'), enabled: isAdmin })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: { enabled: boolean }[] }>('/api/mailboxes'), enabled: isAdmin })
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: { enabled: boolean }[] }>('/api/automation-rules'), enabled: allows('manage_rules') })
  const tpl = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: unknown[] }>('/api/reply-templates'), enabled: allows('manage_templates') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: unknown[] }>('/api/tags') })
  const projects = useQuery({ queryKey: ['project-counts'], queryFn: () => get<{ items: unknown[] }>('/api/tickets/project-counts'), enabled: allows('manage_clients') })
  const groups = useQuery({ queryKey: ['ticket-groups'], queryFn: () => get<{ items: unknown[] }>('/api/ticket-groups'), enabled: allows('manage_clients') })
  const teamsQ = useTeams()
  const roles = useRoles(isAdmin)
  const notices = useQuery({ queryKey: ['customer-notifications'], queryFn: () => get<{ items: NoticeTemplate[] }>('/api/customer-notifications'), enabled: allows('manage_notices') })
  const nOn = notices.data?.items.filter((n) => n.enabled).length
  const feed = useQuery({ queryKey: ['cal-feed'], queryFn: () => get<{ active: boolean }>('/api/calendar/feed'), enabled: isAdmin })
  const codes = me?.recovery_codes_remaining ?? 10
  const nMb = mbs.data?.items.length
  return {
    mailboxes: nMb === undefined ? undefined : nMb === 0
      ? { text: 'No mailbox connected', warn: true }
      : { text: `${nMb} connected${mbs.data!.items.some((m) => !m.enabled) ? ' · some paused' : ''}`, ok: true },
    rules: rules.data && { text: rules.data.items.length ? `${count(rules.data.items.length, 'rule')} · ${rules.data.items.filter((r) => r.enabled).length} on` : 'No rules yet', ok: rules.data.items.length > 0 },
    templates: tpl.data && { text: tpl.data.items.length ? count(tpl.data.items.length, 'template') : 'No templates yet', ok: tpl.data.items.length > 0 },
    projects: projects.data && groups.data && { text: `${count(projects.data.items.length, 'client')} · ${count(groups.data.items.length, 'group')}`, ok: groups.data.items.length > 0 },
    roles: roles.data && { text: roles.data.items.length ? `${roles.data.items.length} of your own` : 'Built-in ones only' },
    teams: teamsQ.data && { text: teamsQ.data.length ? count(teamsQ.data.length, 'team') : 'No teams yet', ok: teamsQ.data.length > 0 },
    'customer-notifications': notices.data && { text: nOn ? `${nOn} of ${notices.data.items.length} on` : 'All off', ok: !!nOn },
    tags: tags.data && { text: tags.data.items.length ? count(tags.data.items.length, 'tag') : 'No tags yet', ok: tags.data.items.length > 0 },
    'calendar-feed': feed.data && { text: feed.data.active ? 'Feed is on' : 'Off', ok: feed.data.active },
    security: me && (codes < 3
      ? { text: `2FA on · only ${codes} recovery codes left`, warn: true, ok: true }
      : { text: `2FA on · ${codes} recovery codes`, ok: true }),
    agents: agents.data && { text: `${agents.data.items.filter((a) => a.status === 'active').length} active${agents.data.items.some((a) => a.status === 'invited') ? ` · ${agents.data.items.filter((a) => a.status === 'invited').length} invited` : ''}`, ok: agents.data.items.length > 1 },
    about: version.data?.version ? { text: `Version ${version.data.version}` } : undefined,
  }
}
