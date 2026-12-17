import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { ToolsNotSupportedError } from '../ai/llmProvider.js'
import { runMcpAssistedChat } from '../ai/orchestrator.js'
import { createAgetipMcpServer } from '../mcp/createServer.js'
import { createDefaultWorkspace } from '../mcp/dataStore.js'
import type { ActionProposal, McpSessionContext, UserRole, WorkspaceSnapshot } from '../mcp/types.js'

function buildTestWorkspace(): WorkspaceSnapshot {
  const ws = createDefaultWorkspace()
  ws.personnel = [
    {
      id: 'per-1',
      name: 'Moussa Ndiaye',
      email: 'm.ndiaye@agetip.sn',
      position: 'Administrateur Systèmes & Réseaux',
      department: 'Service informatique',
    },
    {
      id: 'per-2',
      name: 'Aminata Diop',
      email: 'a.diop@agetip.sn',
      position: 'Responsable Comptabilité',
      department: 'Direction Financière',
    },
  ]
  ws.documents = [
    {
      name: 'Procedure-Incident-Reseau-AGETIP.md',
      size: 1200,
      type: 'text/markdown',
      path: 'local/proc-reseau.md',
      uploadedAt: '2026-10-01T10:00:00Z',
      inlineText: [
        '# Procédure de gestion des incidents réseau AGETIP',
        '',
        '## 1. Perte de connexion au siège',
        'Vérifier en priorité le routeur SONATEL principal, le commutateur cœur de salle serveur et l’alimentation de l’onduleur.',
        'En cas de coupure prolongée dépassant 15 minutes, basculer sur la liaison de secours et notifier le chef du service informatique.',
        '',
        '## 2. Climatisation salle serveur (CLIM-05)',
        'Si la température dépasse 26°C ou si CLIM-05 passe en alerte, déclencher immédiatement une fiche d’incident critique et contacter le prestataire froid.',
      ].join('\n'),
    },
  ]
  return ws
}

async function connectTestClient(session: McpSessionContext) {
  const server = createAgetipMcpServer(session)
  const client = new Client({ name: 'agetip-test-client', version: '1.0.0' }, { capabilities: {} })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
  return {
    client,
    close: async () => {
      await Promise.allSettled([client.close(), server.close()])
    },
  }
}

function parseToolJson(result: unknown): Record<string, unknown> {
  const r = result as { content?: Array<{ type?: string; text?: string }> }
  const text = r.content?.find(c => c.type === 'text')?.text ?? '{}'
  return JSON.parse(text) as Record<string, unknown>
}

describe('AGETIP MCP Server — Protocol, RBAC, Analytics, RAG & Guided Actions', () => {
  it('enforces RBAC tool visibility across admin, technician, finance and reader roles', async () => {
    const snapshot = buildTestWorkspace()

    const listNamesFor = async (role: UserRole) => {
      const { client, close } = await connectTestClient({ role, snapshot, webSearchEnabled: true })
      try {
        const listed = await client.listTools()
        return new Set(listed.tools.map(t => t.name))
      } finally {
        await close()
      }
    }

    const adminTools = await listNamesFor('admin')
    const techTools = await listNamesFor('technician')
    const financeTools = await listNamesFor('finance')
    const readerTools = await listNamesFor('reader')

    assert.equal(adminTools.size, 15)
    assert.ok(adminTools.has('analyze_sonatel_invoices'))
    assert.ok(adminTools.has('propose_incident'))

    assert.ok(!techTools.has('analyze_sonatel_invoices'))
    assert.ok(techTools.has('propose_incident'))
    assert.ok(techTools.has('propose_maintenance'))
    assert.ok(techTools.has('propose_toner_movement'))

    assert.ok(financeTools.has('analyze_sonatel_invoices'))
    assert.ok(!financeTools.has('propose_incident'))

    assert.ok(!readerTools.has('analyze_sonatel_invoices'))
    assert.ok(!readerTools.has('propose_incident'))
    assert.ok(readerTools.has('search_incidents'))
    assert.ok(readerTools.has('search_knowledge_base'))
  })

  it('computes exact incident analytics, diagnoses similar cases, and correlates RAG documents', async () => {
    const snapshot = buildTestWorkspace()
    const { client, close } = await connectTestClient({ role: 'technician', snapshot, webSearchEnabled: false })
    try {
      const statsRes = parseToolJson(await client.callTool({ name: 'analyze_incidents', arguments: { year: '2026' } }))
      const kpis = statsRes.kpis as Record<string, unknown>
      assert.equal(kpis.total, 10)
      assert.equal(kpis.open, 9)
      assert.equal(kpis.closed, 1)
      assert.equal(kpis.criticalTotal, 2)
      assert.equal(kpis.avgResolutionTime, '4h 20min')

      const diagRes = parseToolJson(
        await client.callTool({
          name: 'diagnose_similar_incidents',
          arguments: { symptom: 'clavier défectueux HP ProBook', type: 'Matériel' },
        }),
      )
      const similar = diagRes.similarIncidents as Array<{ id: string; treatments: string }>
      assert.ok(similar.length >= 1)
      assert.equal(similar[0].id, 'INC-2026-0013')
      assert.equal(similar[0].treatments, 'Remplacement du clavier')

      const ragRes = parseToolJson(
        await client.callTool({
          name: 'search_knowledge_base',
          arguments: { query: 'climatisation salle serveur CLIM-05 température' },
        }),
      )
      const hits = ragRes.hits as Array<{ documentName: string; section: string; excerpt: string }>
      assert.ok(hits.length >= 1)
      assert.equal(hits[0].documentName, 'Procedure-Incident-Reseau-AGETIP.md')
      assert.match(hits[0].excerpt, /26°C/)
    } finally {
      await close()
    }
  })

  it('provides equipment 360°, toner stock, personnel cross-links, and SONATEL invoice audit', async () => {
    const snapshot = buildTestWorkspace()
    const { client, close } = await connectTestClient({ role: 'admin', snapshot, webSearchEnabled: false })
    try {
      const eq360 = parseToolJson(
        await client.callTool({ name: 'get_equipment_360', arguments: { query: 'CLIM-05' } }),
      )
      const assets = eq360.assets as Array<{ reference: string; riskLevel: string; openIncidentsCount: number; maintenances: unknown[] }>
      assert.equal(assets.length, 1)
      assert.equal(assets[0].reference, 'CLIM-05')
      assert.equal(assets[0].riskLevel, 'Élevé')
      assert.equal(assets[0].openIncidentsCount, 1)
      assert.equal(assets[0].maintenances.length, 1)

      const invoices = parseToolJson(await client.callTool({ name: 'analyze_sonatel_invoices', arguments: {} }))
      assert.equal(invoices.totalInvoices, 3)
      assert.equal(invoices.totalAmountXof, 473000)
      assert.equal(invoices.pendingValidationCount, 1)

      const personnel = parseToolJson(
        await client.callTool({ name: 'search_personnel', arguments: { query: 'Ndiaye', includeRelations: true } }),
      )
      const members = personnel.personnel as Array<{ email: string; openIncidents: unknown[] }>
      assert.equal(members.length, 1)
      assert.equal(members[0].email, 'm.ndiaye@agetip.sn')
      assert.ok(members[0].openIncidents.length >= 1)
    } finally {
      await close()
    }
  })

  it('generates validated guided action proposals without mutating underlying records', async () => {
    const snapshot = buildTestWorkspace()
    const proposals: ActionProposal[] = []
    const { client, close } = await connectTestClient({
      role: 'technician',
      userDisplayName: 'Technicien Test',
      snapshot,
      proposals,
    })
    try {
      const incProp = parseToolJson(
        await client.callTool({
          name: 'propose_incident',
          arguments: {
            description: 'Surchauffe climatisation salle serveur',
            type: 'Climatisation',
            classification: 'Critique',
            equipment: 'CLIM-05',
          },
        }),
      )
      assert.equal(incProp.status, 'PROPOSAL_CREATED_AWAITING_USER_CONFIRMATION')
      assert.equal(proposals.length, 1)
      assert.equal(proposals[0].kind, 'create_incident')
      if (proposals[0].kind === 'create_incident') {
        assert.equal(proposals[0].incident.id, `INC-${new Date().getFullYear()}-0030`)
        assert.equal(proposals[0].incident.equipment, 'CLIM-05 — Salle serveur 5')
      }

      const tonerProp = parseToolJson(
        await client.callTool({
          name: 'propose_toner_movement',
          arguments: {
            tonerQuery: 'CF259A',
            movement: 'Sortie',
            quantity: 2,
            reason: 'Direction financière',
          },
        }),
      )
      assert.equal(tonerProp.projectedStock, 4)
      assert.equal(proposals.length, 2)
      // Verify snapshot was NOT mutated silently
      assert.equal(snapshot.incidents.length, 10)
    } finally {
      await close()
    }
  })

  it('exposes live MCP resources and prompts with RBAC redaction for reader', async () => {
    const snapshot = buildTestWorkspace()
    const { client, close } = await connectTestClient({ role: 'reader', snapshot })
    try {
      const resources = await client.listResources()
      assert.equal(resources.resources.length, 5)

      const dashboardRes = await client.readResource({ uri: 'agetip://dashboard/summary' })
      const content = dashboardRes.contents[0]
      assert.ok('text' in content && typeof content.text === 'string')
      const summary = JSON.parse(content.text) as { facturesSonatel: { restricted?: boolean } }
      assert.equal(summary.facturesSonatel.restricted, true)

      const prompts = await client.listPrompts()
      assert.equal(prompts.prompts.length, 4)

      const diagPrompt = await client.getPrompt({
        name: 'diagnose_incident',
        arguments: { symptom: 'Perte réseau', equipment: 'Réseau — Siège' },
      })
      assert.equal(diagPrompt.messages.length, 1)
    } finally {
      await close()
    }
  })

  it('orchestrates native multi-step MCP tool calling and graceful fallback for non-tool models', async () => {
    const snapshot = buildTestWorkspace()

    // A) Native tool-calling loop
    let callStep = 0
    const nativeOutput = await runMcpAssistedChat({
      messages: [{ role: 'user', content: 'Analyse les incidents 2026 et prépare une fiche pour CLIM-05.' }],
      session: { role: 'technician', snapshot, webSearchEnabled: false },
      llmCaller: async (_messages, tools) => {
        callStep += 1
        if (callStep === 1) {
          assert.ok(tools.some(t => t.name === 'analyze_incidents'))
          assert.ok(!tools.some(t => t.name === 'analyze_sonatel_invoices'))
          return {
            provider: 'ollama',
            model: 'qwen2.5:3b',
            content: '',
            toolCalls: [
              { id: 'c1', name: 'analyze_incidents', arguments: { year: '2026' } },
              {
                id: 'c2',
                name: 'propose_incident',
                arguments: {
                  description: 'Coupure CLIM-05 en salle serveur',
                  type: 'Climatisation',
                  classification: 'Critique',
                  equipment: 'CLIM-05',
                },
              },
            ],
          }
        }
        return {
          provider: 'ollama',
          model: 'qwen2.5:3b',
          content: 'En 2026, 10 incidents ont été recensés (9 ouverts, 1 clôturé). Une fiche critique a été préparée pour CLIM-05.',
          toolCalls: [],
        }
      },
    })

    assert.equal(nativeOutput.meta.mode, 'native_mcp_tools')
    assert.equal(nativeOutput.toolTraces.length, 2)
    assert.equal(nativeOutput.proposals.length, 1)
    assert.match(nativeOutput.answer, /10 incidents/)

    // B) Fallback when a local model does not support native tools
    const fallbackOutput = await runMcpAssistedChat({
      messages: [{ role: 'user', content: 'Fais un bilan des alertes et du stock de cartouches.' }],
      session: { role: 'reader', snapshot, webSearchEnabled: false },
      llmCaller: async (messages, tools) => {
        if (tools.length > 0) {
          throw new ToolsNotSupportedError('Model does not support tools')
        }
        const sys = messages.find(m => m.role === 'system')?.content ?? ''
        assert.match(sys, /get_platform_alerts/)
        assert.match(sys, /get_toner_stock_status/)
        return {
          provider: 'ollama',
          model: 'legacy-model',
          content: 'Synthèse générée à partir des outils MCP routés automatiquement.',
          toolCalls: [],
        }
      },
    })

    assert.equal(fallbackOutput.meta.mode, 'routed_mcp_tools')
    assert.ok(fallbackOutput.toolTraces.some(t => t.tool === 'get_platform_alerts'))
    assert.ok(fallbackOutput.toolTraces.some(t => t.tool === 'get_toner_stock_status'))
  })
})
