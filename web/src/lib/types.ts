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
