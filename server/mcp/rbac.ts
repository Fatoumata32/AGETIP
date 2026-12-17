import { createHash } from 'node:crypto'
import type { UserRole } from './types.js'

export const ADMIN_EMAIL = 'fatoumata@agetip.sn'

export type AuthenticatedActor = {
  userId?: string
  email?: string
  displayName?: string
  role: UserRole
  idToken?: string
  authMode: 'firebase' | 'local'
}

export type RoleCapabilities = {
  canReadInvoices: boolean
  canProposeIncident: boolean
  canProposeMaintenance: boolean
  canProposeTonerMovement: boolean
  canReadPersonnel: boolean
}

export function normalizeRole(value: unknown): UserRole {
  if (value === 'admin' || value === 'technician' || value === 'finance' || value === 'reader') {
    return value
  }
  return 'reader'
}

export function getRoleCapabilities(role: UserRole): RoleCapabilities {
  return {
    canReadInvoices: role === 'admin' || role === 'finance',
    canProposeIncident: role === 'admin' || role === 'technician',
    canProposeMaintenance: role === 'admin' || role === 'technician',
    canProposeTonerMovement: role === 'admin' || role === 'technician',
    canReadPersonnel: true,
  }
}

export function getAllowedToolNamesForRole(role: UserRole, webSearchEnabled = true): Set<string> {
  const caps = getRoleCapabilities(role)
  const allowed = new Set<string>([
    'get_dashboard_overview',
    'get_platform_alerts',
    'search_incidents',
    'analyze_incidents',
    'diagnose_similar_incidents',
    'get_equipment_360',
    'get_toner_stock_status',
    'list_maintenances',
    'search_personnel',
    'search_knowledge_base',
  ])

  if (caps.canReadInvoices) {
    allowed.add('analyze_sonatel_invoices')
  }
  if (webSearchEnabled) {
    allowed.add('web_search')
  }
  if (caps.canProposeIncident) {
    allowed.add('propose_incident')
  }
  if (caps.canProposeMaintenance) {
    allowed.add('propose_maintenance')
  }
  if (caps.canProposeTonerMovement) {
    allowed.add('propose_toner_movement')
  }

  return allowed
}

type CachedActor = {
  actor: AuthenticatedActor
  expiresAt: number
}

const authCache = new Map<string, CachedActor>()
const AUTH_CACHE_TTL_MS = 60_000

function tokenCacheKey(idToken: string): string {
  return createHash('sha256').update(idToken).digest('hex')
}

async function fetchUserProfileRoleFromFirestore(
  uid: string,
  idToken: string,
  projectId?: string,
  email?: string,
): Promise<{ role: UserRole; displayName?: string }> {
  const fallbackRole: UserRole = email?.trim().toLowerCase() === ADMIN_EMAIL ? 'admin' : 'reader'
  if (!projectId) {
    return { role: fallbackRole }
  }

  try {
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/user_profiles/${encodeURIComponent(uid)}`
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) {
      return { role: fallbackRole }
    }
    const payload = (await response.json()) as {
      fields?: {
        role?: { stringValue?: string }
        display_name?: { stringValue?: string }
      }
    }
    const role = normalizeRole(payload.fields?.role?.stringValue ?? fallbackRole)
    const displayName = payload.fields?.display_name?.stringValue
    return { role, displayName }
  } catch {
    return { role: fallbackRole }
  }
}

export async function resolveActorFromRequest(options: {
  authorizationHeader?: string
  firebaseApiKey?: string
  firebaseProjectId?: string
  defaultLocalRole?: UserRole
}): Promise<{ ok: true; actor: AuthenticatedActor } | { ok: false; status: number; message: string }> {
  const { authorizationHeader, firebaseApiKey, firebaseProjectId, defaultLocalRole = 'admin' } = options

  if (!firebaseApiKey) {
    return {
      ok: true,
      actor: {
        role: defaultLocalRole,
        displayName: 'Mode local AGETIP',
        authMode: 'local',
      },
    }
  }

  const idToken = authorizationHeader?.startsWith('Bearer ') ? authorizationHeader.slice(7).trim() : ''
  if (!idToken) {
    return {
      ok: false,
      status: 401,
      message: 'Connectez-vous pour utiliser l’assistant et le serveur MCP AGETIP.',
    }
  }

  const key = tokenCacheKey(idToken)
  const cached = authCache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, actor: cached.actor }
  }

  try {
    const authResponse = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(5_000),
      },
    )

    if (!authResponse.ok) {
      return {
        ok: false,
        status: 401,
        message: 'La session Firebase a expiré. Reconnectez-vous.',
      }
    }

    const authPayload = (await authResponse.json()) as {
      users?: Array<{ localId?: string; email?: string; displayName?: string }>
    }
    const firebaseUser = authPayload.users?.[0]
    if (!firebaseUser?.localId) {
      return {
        ok: false,
        status: 401,
        message: 'La session Firebase a expiré. Reconnectez-vous.',
      }
    }

    const profile = await fetchUserProfileRoleFromFirestore(
      firebaseUser.localId,
      idToken,
      firebaseProjectId,
      firebaseUser.email,
    )

    const actor: AuthenticatedActor = {
      userId: firebaseUser.localId,
      email: firebaseUser.email,
      displayName: profile.displayName || firebaseUser.displayName || firebaseUser.email,
      role: profile.role,
      idToken,
      authMode: 'firebase',
    }

    authCache.set(key, { actor, expiresAt: Date.now() + AUTH_CACHE_TTL_MS })
    return { ok: true, actor }
  } catch (error) {
    console.error('Impossible de vérifier la session Firebase.', error)
    return {
      ok: false,
      status: 503,
      message: 'Le service d’authentification Firebase est temporairement inaccessible.',
    }
  }
}
