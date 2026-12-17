import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { createAgetipMcpServer } from '../mcp/createServer.js'
import { normalizeFrench } from '../mcp/rag.js'
import type {
  ActionProposal,
  McpSessionContext,
  ToolTrace,
  UserRole,
  WebSourceLink,
} from '../mcp/types.js'
import {
  chatWithLlm,
  getActiveLlmConfig,
  ToolsNotSupportedError,
  type LlmMessage,
  type LlmProviderKind,
  type LlmToolDefinition,
  type LlmTurnResult,
} from './llmProvider.js'

export type AssistantChatMessage = {
  role: 'assistant' | 'user'
  content: string
}

export type OrchestratedAssistantInput = {
  messages: AssistantChatMessage[]
  session: McpSessionContext
  /** Optional legacy fallback context string if frontend sends extra text */
  extraContext?: string
  /** Optional injectable LLM caller for tests */
  llmCaller?: (messages: LlmMessage[], tools: LlmToolDefinition[]) => Promise<LlmTurnResult>
}

export type OrchestratedAssistantOutput = {
  answer: string
  sources: string[]
  webSources: WebSourceLink[]
  toolTraces: ToolTrace[]
  proposals: ActionProposal[]
  meta: {
    provider: LlmProviderKind
    model: string
    mode: 'native_mcp_tools' | 'routed_mcp_tools'
    rounds: number
    role: UserRole
  }
}

type PlannedCall = {
  name: string
  arguments: Record<string, unknown>
}

const TOOL_LABEL_MAP: Record<string, string> = {
  get_dashboard_overview: 'Vue globale AGETIP',
  get_platform_alerts: 'Alertes prioritaires',
  search_incidents: 'Fiches d’incidents',
  analyze_incidents: 'Analytique incidents',
  diagnose_similar_incidents: 'Diagnostic incidents similaires',
  get_equipment_360: 'Parc informatique & Climatisation',
  get_toner_stock_status: 'Stock cartouches & mouvements',
  list_maintenances: 'Calendrier maintenances',
  analyze_sonatel_invoices: 'Factures SONATEL',
  search_personnel: 'Répertoire du personnel',
  search_knowledge_base: 'Base documentaire RAG',
  web_search: 'Recherche Web externe',
  propose_incident: 'Brouillon fiche d’incident',
  propose_maintenance: 'Proposition de maintenance',
  propose_toner_movement: 'Proposition mouvement stock',
}

function buildSystemPrompt(role: UserRole, webSearchEnabled: boolean, extraContext?: string): string {
  const today = new Date().toISOString().slice(0, 10)
  return [
    'Tu es l’assistant interne AGETIP (Informatique & Technique), propulsé par le serveur MCP AGETIP.',
    `Date du jour : ${today}. Rôle authentifié de l’utilisateur : ${role}.`,
    'Réponds dans la langue de l’utilisateur ; utilise un français professionnel, naturel, concis et chaleureux si la question est en français.',
    'Commence directement par la réponse utile, sans formule d’accueil ni répétition de la question.',
    'RÈGLE CRITIQUE MCP : tu disposes d’outils MCP en direct sur les vraies données AGETIP. Appelle TOUJOURS les outils appropriés avant de répondre à toute question portant sur les incidents, statistiques, équipements, climatisations, cartouches/toners, maintenances, factures SONATEL, personnel ou documents internes.',
    'N’invente JAMAIS de numéro d’incident, de chiffre, de montant FCFA, de délai de résolution ou de procédure absente des résultats d’outils.',
    'Pour un problème technique ou dépannage : appelle `diagnose_similar_incidents` (et `search_knowledge_base` si pertinent), cite les numéros INC-xxxx résolus, leurs causes, traitements qui ont fonctionné et temps de résolution, puis donne des étapes numérotées claires.',
    'Si l’utilisateur demande explicitement de créer/déclarer un incident, planifier une maintenance ou enregistrer un mouvement de stock, appelle l’outil `propose_*` correspondant (si disponible pour son rôle) et explique qu’un brouillon prêt à valider vient d’être préparé.',
    webSearchEnabled
      ? 'La recherche Web est activée : tu peux appeler `web_search` en complément si les données internes ne suffisent pas, en distinguant toujours clairement les faits internes AGETIP des sources Web externes.'
      : 'La recherche Web externe est désactivée : appuie-toi exclusivement sur les outils internes AGETIP et la base documentaire.',
    'Signale tout risque avant une action destructrice ou pouvant interrompre un service. Ne demande jamais de mot de passe ou de clé secrète.',
    extraContext ? `Contexte complémentaire transmis :\n${extraContext.slice(0, 6_000)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

export function looksLikeAgetipDataQuestion(question: string): boolean {
  const q = normalizeFrench(question)
  return /(incident|panne|ticket|inc-|bug|probleme|resoudre|regler|depann|cause|solution|delai|mttr|equipement|parc|materiel|pc|ecran|imprimante|inv-|clim|serveur|cartouche|toner|stock|encre|rupture|maintenance|entretien|facture|sonatel|fcfa|montant|budget|personnel|employe|collaborateur|equipe|email|mail|service|direction|document|procedure|manuel|bilan|synthese|resume|alerte|critique|rapport|plateforme|agetip|etat|statut|ouvert|cloture)/.test(q)
}

export function planDeterministicMcpTools(
  question: string,
  allowedTools: Set<string>,
  webSearchEnabled: boolean,
): PlannedCall[] {
  const q = normalizeFrench(question)
  const yearMatch = question.match(/\b(20\d{2})\b/)?.[1]
  const calls: PlannedCall[] = []

  const add = (name: string, args: Record<string, unknown> = {}) => {
    if (!allowedTools.has(name)) return
    if (calls.some(c => c.name === name && JSON.stringify(c.arguments) === JSON.stringify(args))) return
    calls.push({ name, arguments: args })
  }

  const asksOverview = /\b(bilan|synthese|resume|global|vue|situation|point complet|etat general|plateforme|rapport|tableau de bord)\b/.test(q)
  const asksAlerts = /\b(alerte|urgent|priorit|critique|attention|vigilance|en panne|rupture|retard)\b/.test(q)
  const asksTroubleshoot = /\b(comment regler|comment resoudre|depann|reparer|solution|cause|pourquoi|marche pas|inaccessible|lenteur|panne|coupe)\b/.test(q)
  const asksIncidentStats = /\b(analyse|statistique|combien|temps moyen|mttr|repartition|tendance|kpi|taux)\b/.test(q) && /\b(incident|panne|ticket|resolution|clotur)\b/.test(q)
  const asksIncidents = /\b(incident|ticket|inc-|ouvert|clotur|signale|assigne)\b/.test(q)
  const asksEquipment = /\b(parc|equipement|materiel|ordinateur|pc|ecran|imprimante|poste|inv-|clim|climatisation|serveur|btu)\b/.test(q)
  const asksToner = /\b(cartouche|toner|stock|encre|seuil|rupture|commander|mouvement|mvt-)\b/.test(q)
  const asksMaintenance = /\b(maintenance|entretien|preventi|intervention|planifi|echeance|mai-)\b/.test(q)
  const asksInvoices = /\b(facture|sonatel|montant|fcfa|depense|budget|cout|valider|telephonie|internet|mobile|son-)\b/.test(q)
  const asksPersonnel = /\b(personnel|employe|collaborateur|equipe|contact|email|mail|annuaire|repertoire|qui est|direction|service)\b/.test(q)
  const asksDocs = /\b(document|procedure|manuel|guide|politique|regle|base de connaissances|fichier|pdf|word|excel)\b/.test(q)

  if (asksOverview) add('get_dashboard_overview')
  if (asksAlerts || asksOverview) add('get_platform_alerts', { includeMedium: true })

  if (asksTroubleshoot) {
    add('diagnose_similar_incidents', { symptom: question.slice(0, 220), limit: 6 })
  }
  if (asksIncidentStats) {
    add('analyze_incidents', yearMatch ? { year: yearMatch } : {})
  } else if (asksIncidents && !asksTroubleshoot) {
    const status = /\bouvert/.test(q) ? 'open' : /\bclotur|resolu/.test(q) ? 'closed' : 'all'
    add('search_incidents', {
      status,
      ...(yearMatch ? { year: yearMatch } : {}),
      limit: 15,
    })
  }

  if (asksEquipment) {
    const category = /\bclim|climatisation/.test(q) && !/\bparc|ordinateur|pc|ecran/.test(q)
      ? 'climatisation'
      : /\bparc|ordinateur|pc|ecran|imprimante/.test(q) && !/\bclim/.test(q)
        ? 'informatique'
        : 'all'
    add('get_equipment_360', { category })
  }

  if (asksToner) {
    add('get_toner_stock_status', {
      onlyLowStock: /\b(bas|seuil|rupture|commander|manque)\b/.test(q),
      includeRecentMovements: true,
    })
  }

  if (asksMaintenance) {
    add('list_maintenances', {
      onlyUpcomingOrOverdue: /\b(venir|prochain|retard|echu|urgent)\b/.test(q),
    })
  }

  if (asksInvoices) {
    add('analyze_sonatel_invoices', {})
  }

  if (asksPersonnel) {
    add('search_personnel', { includeRelations: true })
  }

  if (asksDocs || asksTroubleshoot) {
    add('search_knowledge_base', { query: question.slice(0, 220), topK: 5 })
  }

  // If no specific module triggered yet, query dashboard + knowledge base
  if (!calls.length && looksLikeAgetipDataQuestion(question)) {
    add('get_dashboard_overview')
    add('search_knowledge_base', { query: question.slice(0, 220), topK: 4 })
  }

  if (webSearchEnabled && (/\b(web|internet|en ligne|erreur windows|code erreur|documentation officielle|hp|dell|cisco|microsoft)\b/.test(q) || !calls.length)) {
    add('web_search', { query: question.slice(0, 180), maxResults: 5 })
  }

  return calls.slice(0, 5)
}

function extractTextFromMcpResult(rawResult: unknown): { text: string; isError: boolean; summary?: string } {
  const res = rawResult as {
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
    _meta?: { summary?: string }
  }
  const text = (res.content ?? [])
    .filter(item => item.type === 'text' && typeof item.text === 'string')
    .map(item => item.text!)
    .join('\n')
    .trim()
  return {
    text: text || '{}',
    isError: Boolean(res.isError),
    summary: typeof res._meta?.summary === 'string' ? res._meta.summary : undefined,
  }
}

function collectCitedDocumentNames(toolName: string, rawJsonText: string, sourcesSet: Set<string>) {
  if (toolName !== 'search_knowledge_base' && toolName !== 'diagnose_similar_incidents') return
  try {
    const parsed = JSON.parse(rawJsonText) as {
      hits?: Array<{ documentName?: string }>
      relatedProcedures?: Array<{ documentName?: string }>
    }
    for (const hit of parsed.hits ?? []) {
      if (hit.documentName) sourcesSet.add(`Document : ${hit.documentName}`)
    }
    for (const proc of parsed.relatedProcedures ?? []) {
      if (proc.documentName) sourcesSet.add(`Document : ${proc.documentName}`)
    }
  } catch {
    // ignore
  }
}

export async function runMcpAssistedChat(input: OrchestratedAssistantInput): Promise<OrchestratedAssistantOutput> {
  const proposals: ActionProposal[] = []
  const webSources: WebSourceLink[] = []
  const toolTraces: ToolTrace[] = []
  const sourcesSet = new Set<string>()

  const session: McpSessionContext = {
    ...input.session,
    proposals,
    webSources,
  }

  const mcpServer = createAgetipMcpServer(session)
  const mcpClient = new Client(
    { name: 'agetip-backend-orchestrator', version: '1.0.0' },
    { capabilities: {} },
  )

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([mcpServer.connect(serverTransport), mcpClient.connect(clientTransport)])

  const activeConfig = getActiveLlmConfig()
  const callLlm = input.llmCaller ?? ((msgs, tools) => chatWithLlm(msgs, tools, activeConfig))

  try {
    const listed = await mcpClient.listTools()
    const toolDefs: LlmToolDefinition[] = listed.tools.map(t => ({
      name: t.name,
      description: t.description ?? t.title ?? t.name,
      parameters: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
    }))
    const allowedToolNames = new Set(toolDefs.map(t => t.name))

    const lastUserMessage = [...input.messages].reverse().find(m => m.role === 'user')?.content ?? ''
    const webSearchEnabled = Boolean(session.webSearchEnabled)

    const executeMcpTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
      const started = Date.now()
      try {
        const raw = await mcpClient.callTool({ name, arguments: args })
        const extracted = extractTextFromMcpResult(raw)
        const durationMs = Date.now() - started

        toolTraces.push({
          tool: name,
          args,
          ok: !extracted.isError,
          summary: extracted.summary ?? (extracted.isError ? 'Erreur outil MCP' : TOOL_LABEL_MAP[name] ?? name),
          durationMs,
        })

        if (!extracted.isError) {
          sourcesSet.add(TOOL_LABEL_MAP[name] ?? name)
          collectCitedDocumentNames(name, extracted.text, sourcesSet)
        }

        // Keep each tool payload compact enough for small context windows
        return extracted.text.length > 14_000
          ? `${extracted.text.slice(0, 14_000)}\n... [résultat tronqué pour préserver la fenêtre de contexte]`
          : extracted.text
      } catch (error) {
        const durationMs = Date.now() - started
        const message = error instanceof Error ? error.message : 'Erreur d’exécution outil MCP'
        toolTraces.push({
          tool: name,
          args,
          ok: false,
          summary: message,
          durationMs,
        })
        return JSON.stringify({ error: message })
      }
    }

    const baseMessages: LlmMessage[] = [
      { role: 'system', content: buildSystemPrompt(session.role, webSearchEnabled, input.extraContext) },
      ...input.messages.map(m => ({ role: m.role, content: m.content }) as LlmMessage),
    ]

    const conversation: LlmMessage[] = [...baseMessages]
    const seenCallSignatures = new Set<string>()
    const MAX_ROUNDS = 4

    let finalAnswer = ''
    let usedProvider: LlmProviderKind = activeConfig.provider
    let usedModel = activeConfig.model
    let mode: 'native_mcp_tools' | 'routed_mcp_tools' = 'native_mcp_tools'
    let rounds = 0
    let fallbackNeeded = false

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      rounds = round + 1
      let turn: LlmTurnResult
      try {
        turn = await callLlm(conversation, toolDefs)
      } catch (error) {
        if (error instanceof ToolsNotSupportedError) {
          fallbackNeeded = true
          break
        }
        throw error
      }

      usedProvider = turn.provider
      usedModel = turn.model

      if (turn.toolCalls.length > 0) {
        const freshCalls = turn.toolCalls.filter(tc => {
          const sig = `${tc.name}:${JSON.stringify(tc.arguments)}`
          if (seenCallSignatures.has(sig)) return false
          seenCallSignatures.add(sig)
          return true
        })

        if (!freshCalls.length) {
          // Model tried to repeat exact same call: force final answer without tools
          const finalTurn = await callLlm(
            [
              ...conversation,
              {
                role: 'user',
                content: 'Synthétise maintenant la réponse finale en français à partir des résultats d’outils déjà obtenus.',
              },
            ],
            [],
          )
          finalAnswer = finalTurn.content
          break
        }

        conversation.push({
          role: 'assistant',
          content: turn.content,
          toolCalls: freshCalls,
        })

        for (const call of freshCalls) {
          const toolOutput = await executeMcpTool(call.name, call.arguments)
          conversation.push({
            role: 'tool',
            toolCallId: call.id,
            toolName: call.name,
            content: toolOutput,
          })
        }
        continue
      }

      // If on round 0 a small model answered directly WITHOUT invoking any MCP tool on an AGETIP data question,
      // run deterministic MCP tool routing so the final answer is 100% grounded in real platform data!
      if (round === 0 && toolTraces.length === 0 && looksLikeAgetipDataQuestion(lastUserMessage)) {
        fallbackNeeded = true
        break
      }

      finalAnswer = turn.content
      break
    }

    // If loop ended after tool calls without producing a final text answer, synthesize one now
    if (!fallbackNeeded && !finalAnswer) {
      const synthTurn = await callLlm(
        [
          ...conversation,
          {
            role: 'user',
            content: 'Donne maintenant ta réponse finale claire, structurée et chiffrée en français à partir des résultats MCP ci-dessus.',
          },
        ],
        [],
      )
      finalAnswer = synthTurn.content
      usedProvider = synthTurn.provider
      usedModel = synthTurn.model
    }

    // Deterministic MCP tool-routing fallback (guarantees grounding even on 3B / non-tool models)
    if (fallbackNeeded) {
      mode = 'routed_mcp_tools'
      const planned = planDeterministicMcpTools(lastUserMessage, allowedToolNames, webSearchEnabled)
      const toolBlocks: string[] = []
      for (const call of planned) {
        const output = await executeMcpTool(call.name, call.arguments)
        toolBlocks.push(`### Résultat outil MCP \`${call.name}\`\n${output}`)
      }

      const groundedMessages: LlmMessage[] = [
        {
          role: 'system',
          content: [
            buildSystemPrompt(session.role, webSearchEnabled, input.extraContext),
            toolBlocks.length
              ? `=== DONNÉES VÉRIFIÉES RÉCUPÉRÉES VIA LE SERVEUR MCP AGETIP ===\n${toolBlocks.join('\n\n')}`
              : '',
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
        ...input.messages.map(m => ({ role: m.role, content: m.content }) as LlmMessage),
      ]

      const groundedTurn = await callLlm(groundedMessages, [])
      finalAnswer = groundedTurn.content
      usedProvider = groundedTurn.provider
      usedModel = groundedTurn.model
    }

    if (!finalAnswer.trim()) {
      throw new Error('Le moteur IA a renvoyé une réponse vide.')
    }

    return {
      answer: finalAnswer.trim(),
      sources: sourcesSet.size ? [...sourcesSet] : ['Serveur MCP AGETIP'],
      webSources,
      toolTraces,
      proposals,
      meta: {
        provider: usedProvider,
        model: usedModel,
        mode,
        rounds,
        role: session.role,
      },
    }
  } finally {
    await Promise.allSettled([mcpClient.close(), mcpServer.close()])
  }
}
