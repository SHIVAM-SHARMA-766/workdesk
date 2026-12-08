import type { Ticket } from './types'

export const TEMPLATE_VARS = [
  '{{requester.first_name}}', '{{requester.name}}', '{{requester.email}}',
  '{{ticket.subject}}', '{{mailbox.email}}',
]

// Fill a reply template for one ticket. Unknown variables are left visible so
// they get noticed before sending.
export function renderTemplate(body: string, t: Ticket): string {
  const name = t.requester_name.trim()
  const first = name.split(/\s+/)[0] || t.requester_email.split('@')[0]
  const vars: Record<string, string> = {
    'requester.first_name': first,
    'requester.name': name || first,
    'requester.email': t.requester_email,
    'ticket.subject': t.subject,
    'mailbox.email': t.mailbox_email,
  }
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k: string) => vars[k] ?? m)
}
