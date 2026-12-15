import { useQuery } from '@tanstack/react-query'
import {
  Archive, Building2, CalendarClock, CircleUser, ClipboardList, Clock, Gauge, FolderKanban, Info, Keyboard, KanbanSquare, Mail, MailCheck, MessageSquareText, Scissors, ScrollText, ShieldCheck, Tags, UsersRound, Wand2, Workflow,
  type LucideIcon,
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
import type { NoticeTemplate } from '../../lib/types'
import { PoliciesList } from './sla/PoliciesList'
import { BusinessHoursList } from './sla/BusinessHours'
import { OrganisationSection, ProfileSection } from './team/OrgSections'
import { TeamsList } from './team/TeamsList'
import { useAccess } from '../../lib/access'
import { useTeams } from '../../lib/team'

// Status line on a settings card. `ok` drives the "configured" tick and the
// "x of y configured" count of its group; `warn` flags something to fix.
export interface Status { text: string; ok?: boolean; warn?: boolean }

export interface SettingItem {
  key: string
  title: string
  desc: string // one line, shown on the card and in search
  about?: ReactNode // longer help shown at the top of the setting's page
  help?: { title: string; points: ReactNode[] } // side panel: how-to and tips
  icon: LucideIcon
  keywords?: string
  element?: () => ReactNode
  href?: string // lives elsewhere in the app
  admin?: boolean // overrides the group's flag (agents run scenarios, read About)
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
        key: 'mailboxes', help: { title: 'Connecting Gmail', points: [<>Turn on 2-Step Verification for the Google account.</>, <>Google Account → Security → App passwords → create one named “workdesk”.</>, <>Paste the 16-letter password here. Mail stays in Gmail; workdesk keeps a copy for search.</>, <>Each mailbox feeds a default client. Change it any time; untransferred tickets move along.</>] }, title: 'Mailboxes', icon: Mail, keywords: 'gmail imap smtp app password sla signature sync email account',
        desc: 'Connect Gmail accounts; each one feeds a client',
        about: <>Gmail accounts connected over IMAP/SMTP with an app password (Google Account → Security → App passwords). Mail stays in Gmail and is never marked read here.</>,
        element: () => <MailboxesSection />,
      },
      {
        key: 'customer-notifications', title: 'Customer notifications', icon: MailCheck, keywords: 'auto acknowledgement auto reply autoresponder email template resolved closed notify customer bounce',
        desc: 'Automatic emails to customers: acknowledgement, resolved, closed',
        about: 'Emails workdesk sends to the customer by itself when a ticket opens, is resolved or is closed. Each mailbox can use the default wording, its own, or none.',
        help: { title: 'Good automatic emails', points: [<>Keep them short: say you received it, give the ticket number, set expectations.</>, <>Give a client’s mailbox its own wording when they expect their name or terms.</>, <>Bounced addresses, spam and automated mail never get these emails.</>, <>They do not stop the SLA clock: only a real reply counts.</>] },
        element: () => <NoticesList />,
      },
    ],
  },
  {
    key: 'workflow', title: 'Ticket workflow', desc: 'How tickets are sorted, tracked, timed and answered', icon: Workflow, admin: true,
    items: [
      {
        key: 'projects', help: { title: 'How routing works', points: [<>A new mail becomes a ticket in its mailbox's default client.</>, <>Rules can move it into a group (or another client) as it arrives.</>, <>Anything no rule matched stays “Ungrouped”: sort those by hand or add a rule.</>, <>Boards are separate. Any ticket can still become a board issue from its page.</>] }, title: 'Clients & groups', icon: FolderKanban, keywords: 'client project group queue routing github security team',
        desc: 'Where tickets live: clients, and groups inside each one',
        about: 'Every mailbox feeds a default client (one is enough for most teams). Inside a client, groups sort tickets: Billing, Security, Bugs. Rules or a manual move put tickets in a group; anything else stays ungrouped.',
        element: () => <ClientsList />,
      },
      {
        key: 'ticket-statuses', title: 'Statuses', icon: Tags, keywords: 'custom status workflow in progress on hold waiting vendor third party sla pause stage',
        desc: 'Your own steps of the ticket workflow',
        about: 'Add statuses for the steps your team really has, like In progress, On hold or Waiting on vendor. Each behaves like Open or Waiting on them, and can pause the SLA or keep it running.',
        help: { title: 'Good statuses', points: [<>Add one only when it changes what someone does next; tags cover the rest.</>, <>“Behaves like” decides which views show it and what a customer reply does.</>, <>Use <b>SLA paused</b> for waiting you are not accountable for, <b>keeps running</b> for waiting you are.</>, <>Deleting one puts its tickets back on the built-in status.</>] },
        element: () => <StatusesList />,
      },
      {
        key: 'ticket-fields', title: 'Ticket fields', icon: ClipboardList, keywords: 'custom fields type dropdown form properties environment required category',
        desc: 'Type and your own fields on every ticket',
        about: 'Fields agents fill in on a ticket: the built-in Type and your own (dropdowns, text, dates, checkboxes…). They show in the ticket’s fields panel, in filters and in rules.',
        help: { title: 'Good fields', points: [<>Prefer dropdowns: they filter and report cleanly; free text does not.</>, <>Mark a field <b>Required when resolving</b> when a ticket is not done without it.</>, <>Limit a field to some clients when only one needs it.</>, <>Renaming a choice keeps it on tickets; removing one clears it.</>, <>Archive a field you no longer use: its values stay and it can come back.</>] },
        element: () => <FieldsList />,
      },
      {
        key: 'rules', help: { title: 'Writing good rules', points: [<>Order matters: rules run top to bottom. Put specific rules above broad ones.</>, <>Tick “Stop” on routing rules so a later, broader rule cannot override them.</>, <>Use “contains any of” with commas: github.com, gitlab.com.</>, <>Click Preview before saving to see which tickets match.</>, <>Scheduled rules act once per ticket, and again only after the ticket stopped matching.</>, <>Check the preview of a scheduled rule that emails customers: it acts on every match within 5 minutes.</>] }, title: 'Automation rules', icon: Workflow, keywords: 'automation filter triage priority status tag condition action trigger update scheduled time reminder escalate chase close',
        desc: 'On new email, on ticket updates and on a schedule',
        about: 'Three kinds of rules: when an email arrives (sort and route it), when a ticket is updated (react to a status change, a reply, a new owner), and on a schedule (chase quiet customers, escalate stale tickets, close resolved ones). Each kind runs top to bottom.',
        element: () => <RulesList />,
      },
      {
        key: 'sla-policies', title: 'SLA policies', icon: Gauge, keywords: 'sla service level response resolution due overdue escalation reminder targets priority',
        desc: 'Response and resolution targets, reminders and escalation',
        about: 'How fast tickets must be answered and resolved, per priority, for each client or kind of ticket. The first matching policy applies; the default covers the rest.',
        help: { title: 'Setting good targets', points: [<>Start with the default policy; add one per client only when a client has different terms.</>, <>Order matters: put narrow policies (one client, one type) above broad ones.</>, <>Use business hours for office-hours support and calendar hours for 24×7 promises.</>, <>Keep “Pause while waiting” on so time spent waiting on the customer does not count.</>, <>Add an escalation to a lead so missed targets never go unseen.</>] },
        element: () => <PoliciesList />,
      },
      {
        key: 'business-hours', title: 'Business hours', icon: Clock, keywords: 'working hours office time zone holidays calendar weekend sla',
        desc: 'Working days, hours and holidays for SLA clocks',
        element: () => <BusinessHoursList />,
      },
      {
        key: 'templates', help: { title: 'Replies you send often', points: [<>Insert a template from the reply box in any ticket.</>, <>Variables like {'{{requester.first_name}}'} are filled from the ticket.</>, <>Keep one template per situation: confirm a slot, ask for details, close the loop.</>] }, title: 'Reply templates', icon: MessageSquareText, keywords: 'canned responses snippets macros reply',
        desc: 'Reusable replies you insert from the reply box',
        about: 'Pick a template from the reply box in any conversation. Variables are filled from the ticket and contact.',
        element: () => <TemplatesSection />,
      },
      {
        key: 'scenarios', admin: false, title: 'Scenarios', icon: Wand2, keywords: 'scenario macro one click bulk actions escalate close shortcut',
        desc: 'Several ticket changes in one click',
        about: 'A scenario sets status, priority, group, agent, fields and tags, adds a note or notifies people, all in one click from a ticket or from the ticket list. Admins share scenarios with everyone; anyone can keep their own.',
        help: { title: 'Good scenarios', points: [<>Name it for the situation: “Escalate to L2”, not “Priority urgent + team”.</>, <>Use “Assign to: Me” so a shared scenario works for whoever runs it.</>, <>Placeholders like {'{{requester.first_name}}'} work in notes.</>, <>Select tickets in the list to run a scenario on all of them.</>] },
        element: () => <ScenariosList />,
      },
      {
        key: 'tags', help: { title: 'Tags vs groups', points: [<>A ticket lives in one group; it can carry many tags.</>, <>Use groups for where work belongs (GitHub, Security) and tags for cross-cutting labels (invoice, follow-up).</>, <>Tags are shared with issues, pages, boards and contacts.</>] }, title: 'Tags', icon: Tags, keywords: 'labels colors categories',
        desc: 'Shared tags for tickets, tasks, pages, boards and contacts',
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
        about: 'Everyone who signs in to this workdesk. Invite by email; each person gets a role (admin, agent or viewer) and access to the modules you pick. Two-factor sign-in is required for everyone.',
        help: { title: 'Roles at a glance', points: [<><b>Owner</b>: you. Everything, including other admins.</>, <><b>Admin</b>: agents, mailboxes, rules and every module.</>, <><b>Agent</b>: works in the modules you pick; no workspace settings.</>, <><b>Viewer</b>: read-only in the modules you pick — clients, auditors.</>, <>Deactivate someone who leaves: sign-in stops at once and their history stays.</>] },
        element: () => <AgentsList />,
      },
      {
        key: 'teams', title: 'Teams', icon: UsersRound, keywords: 'agent groups l1 l2 soc devops queue round robin members lead cover availability',
        desc: 'Groups of agents, what they cover and who leads them',
        about: 'A team covers clients or groups. Members are told about new tickets there, replies on unowned tickets go to them, and rules can share tickets among those who are available.',
        help: { title: 'Setting up teams', points: [<>One team per kind of work: L1 support, SOC, DevOps.</>, <>Cover a whole client or only some groups inside it.</>, <>Use the rule action <b>Share among a team</b> to hand out tickets in turn; away members are skipped.</>, <>People can be on several teams.</>] },
        element: () => <TeamsList />,
      },
      {
        key: 'audit-log', title: 'Audit log', icon: ScrollText, keywords: 'audit trail history who changed deleted security compliance sign-ins login ip export csv',
        desc: 'Who did what and when, across the whole workspace',
        about: 'Every recorded change: sign-ins, people and access, tickets, settings, rules, boards and pages, with who did it, when and from which IP address. Filter it, open the item, or export it as CSV. Private journal pages stay private.',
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
        about: 'One zip with every ticket and email, contact, board, page, drawing, setting and the activity log, as JSON, CSV and Markdown, with files if you want them. Made in the background, kept for a week; only the owner can start and download one.',
        element: () => <DataExport />,
      },
      {
        key: 'calendar-feed', help: { title: 'Subscribing', points: [<>Create the link and copy it once; it is not shown again.</>, <>Google Calendar → Other calendars → From URL → paste.</>, <>Google refreshes subscribed calendars every few hours.</>, <>Anyone with the link can read the schedule: turn it off or make a new one if it leaks.</>] }, title: 'Calendar feed', icon: CalendarClock, keywords: 'ics google calendar due dates tasks subscribe url',
        desc: 'Subscribe to task due dates in Google Calendar',
        about: 'A private ICS link. Google Calendar → Other calendars → From URL.',
        element: () => <FeedPanel bare />,
      },
      {
        key: 'clipper', help: { title: 'Using the clipper', points: [<>Drag the button to your bookmarks bar.</>, <>On any page, optionally select text, then click it.</>, <>The page and your selection land in Knowledge → Clipped.</>] }, title: 'Web clipper', icon: Scissors, keywords: 'bookmarklet clip save web page browser',
        desc: 'Save any web page and selection to Knowledge',
        element: () => <ClipperSection />,
      },
      {
        key: 'boards', title: 'Board settings', icon: KanbanSquare, keywords: 'columns wip sprint workflow project',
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
        key: 'profile', title: 'Profile', icon: CircleUser, keywords: 'name me my account role access',
        desc: 'Your name, role and what you can open',
        element: () => <ProfileSection />,
      },
      {
        key: 'security', help: { title: 'Staying safe', points: [<>Keep recovery codes somewhere offline; each works once.</>, <>Make new codes if fewer than three are left.</>, <>Sign out any device you don’t recognise, then ask an admin to reset your password.</>] }, title: 'Security', icon: ShieldCheck, keywords: '2fa totp recovery codes sessions devices sign out password',
        desc: 'Two-factor, recovery codes and signed-in devices',
        element: () => <SecuritySection />,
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
  const { isAdmin } = useAccess()
  const items = ITEMS.filter((i) => isAdmin || !(i.admin ?? i.group.admin))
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
  const { isAdmin } = useAccess()
  const version = useVersion()
  const agents = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: { status: string }[] }>('/api/agents'), enabled: isAdmin })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: { enabled: boolean }[] }>('/api/mailboxes'), enabled: isAdmin })
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: { enabled: boolean }[] }>('/api/automation-rules'), enabled: isAdmin })
  const tpl = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: unknown[] }>('/api/reply-templates'), enabled: isAdmin })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: unknown[] }>('/api/tags') })
  const projects = useQuery({ queryKey: ['project-counts'], queryFn: () => get<{ items: unknown[] }>('/api/tickets/project-counts'), enabled: isAdmin })
  const groups = useQuery({ queryKey: ['ticket-groups'], queryFn: () => get<{ items: unknown[] }>('/api/ticket-groups'), enabled: isAdmin })
  const teamsQ = useTeams()
  const notices = useQuery({ queryKey: ['customer-notifications'], queryFn: () => get<{ items: NoticeTemplate[] }>('/api/customer-notifications'), enabled: isAdmin })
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
