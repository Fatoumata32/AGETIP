import dotenv from 'dotenv'
import cors from 'cors'
import express from 'express'
import morgan from 'morgan'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'
import { checkLlmHealth } from './ai/llmProvider.js'
import { runMcpAssistedChat } from './ai/orchestrator.js'
import { createAgetipMcpServer, MCP_SERVER_NAME, MCP_SERVER_VERSION } from './mcp/createServer.js'
import { localStore } from './mcp/dataStore.js'
import { getAllowedToolNamesForRole, normalizeRole, resolveActorFromRequest } from './mcp/rbac.js'
import { moduleNames, type ModuleName } from './mcp/types.js'

dotenv.config({ path: '.env.local', quiet: true })

const app = express()
const port = Number(process.env.PORT ?? 4000)
const firebaseApiKey = process.env.VITE_FIREBASE_API_KEY?.trim()
const firebaseProjectId = (process.env.VITE_FIREBASE_PROJECT_ID ?? process.env.FIREBASE_PROJECT_ID)?.trim()
const defaultLocalRole = normalizeRole(process.env.AGETIP_DEFAULT_ROLE ?? 'admin')

app.use(cors())
app.use(express.json({ limit: '10mb' }))
app.use(morgan('dev'))

const incidentSchema = z.object({
  id: z.string().min(1),
  reportedAt: z.string().min(1),
  reporter: z.string().min(1),
  classification: z.enum(['Critique', 'Majeur', 'Mineur']),
  type: z.string().min(1),
  equipment: z.string().min(1),
  description: z.string().min(1),
  cause: z.string().default(''),
  recordedBy: z.string().min(1),
  assignee: z.string().min(1),
  takenAt: z.string().default(''),
  treatments: z.string().default(''),
  closed: z.boolean().default(false),
  closedAt: z.string().default(''),
  observations: z.string().default(''),
})

const operationalRecordSchema = z.record(z.string(), z.string())

const editableRecordSchema = z
  .object({
    reference: z.string(),
    designation: z.string(),
  })
  .catchall(z.string())

const tonerMovementSchema = z.object({
  reference: z.string().min(1),
  designation: z.string().min(1),
  movement: z.enum(['Entrée', 'Sortie', 'Ajustement']),
  reason: z.string().min(1),
  quantity: z.string().min(1),
  date: z.string().min(1),
})

const personnelRecordSchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string(),
  position: z.string(),
  department: z.string(),
})

const referenceDocumentSchema = z.object({
  name: z.string(),
  size: z.number().default(0),
  type: z.string().default(''),
  path: z.string(),
  textPath: z.string().optional(),
  inlineText: z.string().max(150_000).optional(),
  storageMode: z.enum(['storage', 'firestore', 'local']).optional(),
  uploadedAt: z.string().default(''),
})

const workspaceSnapshotSchema = z
  .object({
    incidents: z.array(incidentSchema).optional(),
    operationalRecords: z
      .object({
        Incidents: z.array(editableRecordSchema).default([]),
        'Factures SONATEL': z.array(editableRecordSchema).default([]),
        'Cartouches (stock)': z.array(editableRecordSchema).default([]),
        'Parc informatique': z.array(editableRecordSchema).default([]),
        Climatisation: z.array(editableRecordSchema).default([]),
        Maintenances: z.array(editableRecordSchema).default([]),
      })
      .optional(),
    tonerMovements: z.array(editableRecordSchema).optional(),
    personnel: z.array(personnelRecordSchema).optional(),
    documents: z.array(referenceDocumentSchema).optional(),
  })
  .optional()

const assistantRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['assistant', 'user']),
        content: z.string().trim().min(1).max(12_000),
      }),
    )
    .min(1)
    .max(20),
  context: z.string().max(40_000).default(''),
  webSearch: z.boolean().default(false),
  workspaceSnapshot: workspaceSnapshotSchema,
})

const jsonResponse = <T,>(payload: T, status = 200) => ({
  status,
  payload,
})

// ===================== HEALTH & MCP DISCOVERY =====================

app.get('/api/health', (_req, res) => {
  res.json(
    jsonResponse({
      ok: true,
      mcpServer: { name: MCP_SERVER_NAME, version: MCP_SERVER_VERSION },
      timestamp: new Date().toISOString(),
    }),
  )
})

app.get('/api/mcp/info', (_req, res) => {
  const adminTools = [...getAllowedToolNamesForRole('admin', true)]
  res.json(
    jsonResponse({
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
      transports: {
        streamableHttp: `http://localhost:${port}/mcp`,
        stdio: 'npm run mcp',
      },
      toolsCount: adminTools.length,
      tools: adminTools,
      resources: [
        'agetip://dashboard/summary',
        'agetip://alerts/active',
        'agetip://incidents/open',
        'agetip://documents/catalog',
        'agetip://schema/roles',
      ],
      prompts: ['diagnose_incident', 'executive_report', 'audit_sonatel', 'maintenance_checkup'],
    }),
  )
})

app.get('/api/assistant/health', async (_req, res) => {
  const llm = await checkLlmHealth()
  const toolsCount = getAllowedToolNamesForRole('admin', true).size
  const httpStatus = llm.ok ? 200 : 503
  res.status(httpStatus).json(
    jsonResponse(
      {
        status: llm.status,
        provider: llm.provider,
        model: llm.model,
        embedModel: llm.embedModel,
        mcp: {
          ready: true,
          name: MCP_SERVER_NAME,
          version: MCP_SERVER_VERSION,
          toolsCount,
          endpoint: `/mcp`,
        },
        message: llm.message,
      },
      httpStatus,
    ),
  )
})

// ===================== STREAMABLE HTTP MCP ENDPOINT (/mcp) =====================

app.post('/mcp', async (req, res) => {
  const authResult = await resolveActorFromRequest({
    authorizationHeader: req.get('authorization'),
    firebaseApiKey,
    firebaseProjectId,
    defaultLocalRole: normalizeRole(process.env.AGETIP_MCP_ROLE ?? defaultLocalRole),
  })

  if (!authResult.ok) {
    res.status(authResult.status).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: authResult.message },
      id: null,
    })
    return
  }

  const server = createAgetipMcpServer({
    role: authResult.actor.role,
    userId: authResult.actor.userId,
    userEmail: authResult.actor.email,
    userDisplayName: authResult.actor.displayName,
    idToken: authResult.actor.idToken,
    webSearchEnabled: (process.env.AGETIP_MCP_WEB_SEARCH ?? 'true').toLowerCase() !== 'false',
  })

  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  })

  res.on('close', () => {
    void transport.close()
    void server.close()
  })

  try {
    await server.connect(transport)
    await transport.handleRequest(req, res, req.body)
  } catch (error) {
    console.error('[MCP HTTP] Erreur lors du traitement de la requête:', error)
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Erreur interne du serveur MCP AGETIP.' },
        id: null,
      })
    }
  }
})

app.get('/mcp', (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Méthode GET non supportée en mode MCP stateless. Utilisez POST /mcp.',
    },
    id: null,
  })
})

app.delete('/mcp', (_req, res) => {
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Méthode DELETE non supportée en mode MCP stateless.',
    },
    id: null,
  })
})

// ===================== MCP-POWERED AI ASSISTANT CHAT =====================

app.post('/api/assistant/chat', async (req, res) => {
  const authResult = await resolveActorFromRequest({
    authorizationHeader: req.get('authorization'),
    firebaseApiKey,
    firebaseProjectId,
    defaultLocalRole,
  })

  if (!authResult.ok) {
    res.status(authResult.status).json(jsonResponse({ message: authResult.message }, authResult.status))
    return
  }

  const parsed = assistantRequestSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Message assistant invalide.', issues: parsed.error.issues }, 400))
    return
  }

  // In local dev mode, also mirror frontend snapshot into localStore so standalone MCP clients stay fresh
  if (authResult.actor.authMode === 'local' && parsed.data.workspaceSnapshot) {
    localStore.syncFromSnapshot(parsed.data.workspaceSnapshot)
  }

  try {
    const result = await runMcpAssistedChat({
      messages: parsed.data.messages,
      extraContext: parsed.data.context || undefined,
      session: {
        role: authResult.actor.role,
        userId: authResult.actor.userId,
        userEmail: authResult.actor.email,
        userDisplayName: authResult.actor.displayName,
        idToken: authResult.actor.idToken,
        webSearchEnabled: parsed.data.webSearch,
        snapshot: parsed.data.workspaceSnapshot,
      },
    })

    res.json(
      jsonResponse({
        answer: result.answer,
        sources: result.sources,
        webSources: result.webSources,
        toolTraces: result.toolTraces,
        proposals: result.proposals,
        meta: result.meta,
      }),
    )
  } catch (error) {
    console.error('Échec de l’orchestration MCP + IA.', error)
    const message =
      error instanceof Error && error.message
        ? error.message
        : 'Le moteur IA (Ollama/LLM) est inaccessible ou a dépassé le délai autorisé.'
    res.status(503).json(jsonResponse({ message }, 503))
  }
})

// ===================== LOCAL PERSISTENT REST ENDPOINTS =====================

app.get('/api/incidents', (_req, res) => {
  res.json(jsonResponse(localStore.getIncidents()))
})

app.post('/api/incidents', (req, res) => {
  const parsed = incidentSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid incident payload', issues: parsed.error.issues }, 400))
    return
  }

  const next = [...localStore.getIncidents(), parsed.data]
  localStore.setIncidents(next)
  res.status(201).json(jsonResponse(parsed.data, 201))
})

app.put('/api/incidents/:id', (req, res) => {
  const { id } = req.params
  const parsed = incidentSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid incident payload', issues: parsed.error.issues }, 400))
    return
  }

  const list = [...localStore.getIncidents()]
  const index = list.findIndex(incident => incident.id === id)
  if (index === -1) {
    res.status(404).json(jsonResponse({ message: 'Incident not found' }, 404))
    return
  }

  list[index] = parsed.data
  localStore.setIncidents(list)
  res.json(jsonResponse(parsed.data))
})

app.delete('/api/incidents/:id', (req, res) => {
  const { id } = req.params
  const list = localStore.getIncidents()
  const next = list.filter(incident => incident.id !== id)
  if (next.length === list.length) {
    res.status(404).json(jsonResponse({ message: 'Incident not found' }, 404))
    return
  }

  localStore.setIncidents(next)
  res.status(204).send()
})

app.get('/api/operational-records', (_req, res) => {
  res.json(jsonResponse(localStore.getOperationalRecords()))
})

app.get('/api/operational-records/:module', (req, res) => {
  const moduleName = req.params.module as ModuleName
  if (!moduleNames.includes(moduleName)) {
    res.status(404).json(jsonResponse({ message: 'Module introuvable' }, 404))
    return
  }

  res.json(jsonResponse(localStore.getOperationalRecords()[moduleName] ?? []))
})

app.post('/api/operational-records/:module', (req, res) => {
  const moduleName = req.params.module as ModuleName
  if (!moduleNames.includes(moduleName)) {
    res.status(404).json(jsonResponse({ message: 'Module introuvable' }, 404))
    return
  }

  const parsed = operationalRecordSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid operational record payload', issues: parsed.error.issues }, 400))
    return
  }

  const record = {
    reference: parsed.data.reference ?? '',
    designation: parsed.data.designation ?? '',
    ...parsed.data,
  }
  const next = [...(localStore.getOperationalRecords()[moduleName] ?? []), record]
  localStore.setModuleRecords(moduleName, next)
  res.status(201).json(jsonResponse(record, 201))
})

app.put('/api/operational-records/:module/:reference', (req, res) => {
  const moduleName = req.params.module as ModuleName
  const reference = req.params.reference
  if (!moduleNames.includes(moduleName)) {
    res.status(404).json(jsonResponse({ message: 'Module introuvable' }, 404))
    return
  }

  const parsed = operationalRecordSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid operational record payload', issues: parsed.error.issues }, 400))
    return
  }

  const rows = [...(localStore.getOperationalRecords()[moduleName] ?? [])]
  const index = rows.findIndex(row => row.reference === reference)
  if (index === -1) {
    res.status(404).json(jsonResponse({ message: 'Record not found' }, 404))
    return
  }

  const record = {
    reference: parsed.data.reference ?? reference,
    designation: parsed.data.designation ?? '',
    ...parsed.data,
  }
  rows[index] = record
  localStore.setModuleRecords(moduleName, rows)
  res.json(jsonResponse(record))
})

app.delete('/api/operational-records/:module/:reference', (req, res) => {
  const moduleName = req.params.module as ModuleName
  const reference = req.params.reference
  if (!moduleNames.includes(moduleName)) {
    res.status(404).json(jsonResponse({ message: 'Module introuvable' }, 404))
    return
  }

  const rows = localStore.getOperationalRecords()[moduleName] ?? []
  const next = rows.filter(row => row.reference !== reference)
  if (next.length === rows.length) {
    res.status(404).json(jsonResponse({ message: 'Record not found' }, 404))
    return
  }

  localStore.setModuleRecords(moduleName, next)
  res.status(204).send()
})

app.get('/api/toner-movements', (_req, res) => {
  res.json(jsonResponse(localStore.getTonerMovements()))
})

app.post('/api/toner-movements', (req, res) => {
  const parsed = tonerMovementSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid toner movement payload', issues: parsed.error.issues }, 400))
    return
  }

  const next = [parsed.data, ...localStore.getTonerMovements()]
  localStore.setTonerMovements(next)
  res.status(201).json(jsonResponse(parsed.data, 201))
})

app.put('/api/toner-movements/:reference', (req, res) => {
  const reference = req.params.reference
  const parsed = tonerMovementSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid toner movement payload', issues: parsed.error.issues }, 400))
    return
  }

  const list = [...localStore.getTonerMovements()]
  const index = list.findIndex(item => item.reference === reference)
  if (index === -1) {
    res.status(404).json(jsonResponse({ message: 'Movement not found' }, 404))
    return
  }

  list[index] = parsed.data
  localStore.setTonerMovements(list)
  res.json(jsonResponse(parsed.data))
})

app.delete('/api/toner-movements/:reference', (req, res) => {
  const reference = req.params.reference
  const list = localStore.getTonerMovements()
  const next = list.filter(item => item.reference !== reference)
  if (next.length === list.length) {
    res.status(404).json(jsonResponse({ message: 'Movement not found' }, 404))
    return
  }

  localStore.setTonerMovements(next)
  res.status(204).send()
})

app.get('/api/modules', (_req, res) => {
  res.json(jsonResponse(moduleNames))
})

app.use((_req, res) => {
  res.status(404).json(jsonResponse({ message: 'Route inconnue' }, 404))
})

app.listen(port, () => {
  console.log(`Backend AGETIP + Serveur MCP (${MCP_SERVER_NAME} v${MCP_SERVER_VERSION}) actifs sur http://localhost:${port}`)
  console.log(`  • API REST      : http://localhost:${port}/api`)
  console.log(`  • MCP HTTP      : http://localhost:${port}/mcp`)
  console.log(`  • MCP Découverte: http://localhost:${port}/api/mcp/info`)
})
