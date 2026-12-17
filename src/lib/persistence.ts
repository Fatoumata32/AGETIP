import type { EditableRecord, OperationalData, PersonnelRecord, ReferenceDocument } from './firebaseData'
import type { Incident } from '../types'

export type ApiEnvelope<T> = {
  status: number
  payload: T
}

const fallbackApiBase = 'http://localhost:4000/api'
const apiBaseUrl = (import.meta.env.VITE_API_URL ?? fallbackApiBase).replace(/\/$/, '')

export function getApiBaseUrl() {
  return apiBaseUrl
}

export async function apiRequest<T>(path: string, method = 'GET', body?: unknown): Promise<T | null> {
  try {
    const request = await fetch(`${apiBaseUrl}${path.startsWith('/') ? path : `/${path}`}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

    if (request.status === 204) return null
    if (!request.ok) {
      console.warn(`API request failed (${request.status}) for ${path}`)
      return null
    }

    const payload = (await request.json()) as ApiEnvelope<T> | T
    if (payload && typeof payload === 'object' && 'payload' in payload && 'status' in payload) {
      return (payload as ApiEnvelope<T>).payload
    }

    return payload as T
  } catch (error) {
    console.warn(`Backend unreachable for ${path}. Falling back to local storage.`, error)
    return null
  }
}

export type WebSourceLink = {
  title: string
  url: string
}

export type AssistantToolTrace = {
  tool: string
  args: Record<string, unknown>
  ok: boolean
  summary: string
  durationMs: number
}

export type AssistantActionProposal =
  | {
      id: string
      kind: 'create_incident'
      title: string
      summary: string
      reason: string
      incident: Incident
    }
  | {
      id: string
      kind: 'create_maintenance'
      title: string
      summary: string
      reason: string
      record: EditableRecord
    }
  | {
      id: string
      kind: 'create_toner_movement'
      title: string
      summary: string
      reason: string
      record: EditableRecord
    }

export type AssistantResponseMeta = {
  provider?: string
  model?: string
  mode?: 'native_mcp_tools' | 'routed_mcp_tools'
  rounds?: number
  role?: string
}

export type WorkspaceAssistantSnapshot = {
  incidents: Incident[]
  operationalRecords: OperationalData
  tonerMovements: EditableRecord[]
  personnel: PersonnelRecord[]
  documents: ReferenceDocument[]
}

export type AssistantReply = {
  answer: string
  sources: string[]
  webSources: WebSourceLink[]
  toolTraces: AssistantToolTrace[]
  proposals: AssistantActionProposal[]
  meta?: AssistantResponseMeta
}

export async function askLocalAssistant(
  messages: Array<{ role: 'assistant' | 'user'; content: string }>,
  context = '',
  accessToken?: string,
  webSearch = false,
  workspaceSnapshot?: WorkspaceAssistantSnapshot,
): Promise<AssistantReply> {
  const response = await fetch(`${apiBaseUrl}/assistant/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ messages, context, webSearch, workspaceSnapshot }),
  })

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string
      payload?: { message?: string }
    } | null
    throw new Error(
      body?.payload?.message ?? body?.message ?? `Le service MCP/IA a répondu avec le statut ${response.status}.`,
    )
  }

  const result = (await response.json()) as {
    answer?: unknown
    sources?: unknown
    webSources?: unknown
    toolTraces?: unknown
    proposals?: unknown
    meta?: AssistantResponseMeta
    payload?: {
      answer?: unknown
      sources?: unknown
      webSources?: unknown
      toolTraces?: unknown
      proposals?: unknown
      meta?: AssistantResponseMeta
    }
  }

  const envelope = result.payload ?? result
  const answer = envelope.answer
  if (typeof answer !== 'string' || !answer.trim()) {
    throw new Error('Le service MCP/IA n’a pas renvoyé de réponse exploitable.')
  }

  const rawSources = envelope.sources
  const sources = Array.isArray(rawSources)
    ? rawSources.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
    : []

  const rawWebSources = envelope.webSources
  const webSources: WebSourceLink[] = Array.isArray(rawWebSources)
    ? rawWebSources.filter(
        (item): item is WebSourceLink =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as WebSourceLink).title === 'string' &&
              typeof (item as WebSourceLink).url === 'string',
          ),
      )
    : []

  const rawTraces = envelope.toolTraces
  const toolTraces: AssistantToolTrace[] = Array.isArray(rawTraces)
    ? rawTraces.filter(
        (item): item is AssistantToolTrace =>
          Boolean(item && typeof item === 'object' && typeof (item as AssistantToolTrace).tool === 'string'),
      )
    : []

  const rawProposals = envelope.proposals
  const proposals: AssistantActionProposal[] = Array.isArray(rawProposals)
    ? rawProposals.filter(
        (item): item is AssistantActionProposal =>
          Boolean(
            item &&
              typeof item === 'object' &&
              typeof (item as AssistantActionProposal).id === 'string' &&
              typeof (item as AssistantActionProposal).kind === 'string',
          ),
      )
    : []

  return {
    answer,
    sources,
    webSources,
    toolTraces,
    proposals,
    meta: envelope.meta,
  }
}
