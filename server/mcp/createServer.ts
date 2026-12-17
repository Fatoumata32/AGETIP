import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { loadWorkspaceForSession } from './dataStore.js'
import { getAllowedToolNamesForRole, getRoleCapabilities } from './rbac.js'
import {
  handleAnalyzeIncidents,
  handleAnalyzeSonatelInvoices,
  handleDiagnoseSimilarIncidents,
  handleGetDashboardOverview,
  handleGetEquipment360,
  handleGetPlatformAlerts,
  handleGetTonerStockStatus,
  handleListMaintenances,
  handleProposeIncident,
  handleProposeMaintenance,
  handleProposeTonerMovement,
  handleSearchIncidents,
  handleSearchKnowledgeBase,
  handleSearchPersonnel,
  handleWebSearch,
  type ToolExecutionResult,
} from './tools.js'
import { moduleNames, type McpSessionContext } from './types.js'

export const MCP_SERVER_NAME = 'agetip-mcp-server'
export const MCP_SERVER_VERSION = '1.0.0'

function toMcpToolResult(result: ToolExecutionResult) {
  return {
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(result.data, null, 2),
      },
    ],
    isError: Boolean(result.isError),
    _meta: {
      summary: result.summary,
    },
  }
}

export function createAgetipMcpServer(session: McpSessionContext): McpServer {
  const allowedTools = getAllowedToolNamesForRole(session.role, session.webSearchEnabled ?? true)

  const server = new McpServer(
    {
      name: MCP_SERVER_NAME,
      version: MCP_SERVER_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      instructions:
        'Serveur MCP officiel de la plateforme AGETIP (Informatique & Technique). Utilisez les outils structurés pour interroger les incidents, équipements, climatisations, stocks de cartouches, maintenances, factures SONATEL (selon rôle), répertoire du personnel, base documentaire RAG et recherche Web.',
    },
  )

  // ===================== TOOLS =====================

  if (allowedTools.has('get_dashboard_overview')) {
    server.registerTool(
      'get_dashboard_overview',
      {
        title: 'Vue d’ensemble AGETIP',
        description:
          'Retourne la synthèse chiffrée en direct de toute la plateforme AGETIP (incidents ouverts/clôturés/critiques, parc informatique en panne, climatisation, stock cartouches, maintenances, personnel, documents indexés et factures SONATEL si autorisé). Idéal pour un bilan global.',
        inputSchema: {},
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async () => toMcpToolResult(await handleGetDashboardOverview(session)),
    )
  }

  if (allowedTools.has('get_platform_alerts')) {
    server.registerTool(
      'get_platform_alerts',
      {
        title: 'Alertes prioritaires de la plateforme',
        description:
          'Liste toutes les alertes opérationnelles classées par gravité (Critique, Haute, Moyenne) : incidents critiques/majeurs ouverts, équipements en panne, climatisation salle serveur, ruptures ou seuils bas de cartouches, maintenances échues/à venir et factures à valider.',
        inputSchema: {
          includeMedium: z.boolean().optional().describe('Inclure les alertes de sévérité moyenne (défaut: true).'),
          upcomingDays: z.number().int().min(1).max(180).optional().describe('Horizon en jours pour les maintenances à venir (défaut: 30).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleGetPlatformAlerts(session, args)),
    )
  }

  if (allowedTools.has('search_incidents')) {
    server.registerTool(
      'search_incidents',
      {
        title: 'Rechercher des fiches d’incidents',
        description:
          'Recherche et filtre les fiches d’incidents AGETIP par mots-clés, statut (open/closed/all), criticité (Critique/Majeur/Mineur), type (Réseau, Matériel, Logiciel, Messagerie, Climatisation, Autre), équipement, technicien assigné, déclarant ou période.',
        inputSchema: {
          query: z.string().optional().describe('Mots-clés libres (description, cause, solution, numéro INC-...).'),
          status: z.enum(['all', 'open', 'closed']).optional().describe('Filtrer par statut: open, closed ou all.'),
          classification: z.enum(['Critique', 'Majeur', 'Mineur']).optional().describe('Criticité exacte.'),
          type: z.string().optional().describe('Type d’incident (ex: Réseau, Messagerie, Matériel, Logiciel, Climatisation).'),
          equipment: z.string().optional().describe('Nom ou référence d’équipement (ex: CLIM-05, INV-023).'),
          assignee: z.string().optional().describe('Nom du technicien assigné (ex: Ndiaye, Diallo).'),
          reporter: z.string().optional().describe('Nom du déclarant.'),
          year: z.string().optional().describe('Année sur 4 chiffres (ex: 2026).'),
          dateFrom: z.string().optional().describe('Date minimale YYYY-MM-DD.'),
          dateTo: z.string().optional().describe('Date maximale YYYY-MM-DD.'),
          limit: z.number().int().min(1).max(50).optional().describe('Nombre maximal de fiches retournées (défaut: 20).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleSearchIncidents(session, args)),
    )
  }

  if (allowedTools.has('analyze_incidents')) {
    server.registerTool(
      'analyze_incidents',
      {
        title: 'Analytique et KPIs des incidents',
        description:
          'Calcule les indicateurs exacts des incidents sur une année ou une période : total, taux de clôture, temps moyen et médian de résolution (MTTR), délai de prise en charge, répartition par type/criticité/mois/technicien, équipements les plus touchés et causes récurrentes.',
        inputSchema: {
          year: z.string().optional().describe('Année ciblée sur 4 chiffres (ex: 2026).'),
          dateFrom: z.string().optional().describe('Date de début YYYY-MM-DD.'),
          dateTo: z.string().optional().describe('Date de fin YYYY-MM-DD.'),
          type: z.string().optional().describe('Limiter l’analyse à un type précis (ex: Réseau).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleAnalyzeIncidents(session, args)),
    )
  }

  if (allowedTools.has('diagnose_similar_incidents')) {
    server.registerTool(
      'diagnose_similar_incidents',
      {
        title: 'Diagnostic par incidents similaires & procédures',
        description:
          'Pour un symptôme ou problème technique donné, identifie les fiches d’incidents résolues les plus proches (causes, traitements qui ont fonctionné, temps de résolution, technicien recommandé) et croise avec les procédures de la base documentaire.',
        inputSchema: {
          symptom: z.string().min(2).describe('Description du problème ou symptôme observé (ex: perte connexion réseau, messagerie inaccessible).'),
          equipment: z.string().optional().describe('Équipement ou service concerné (optionnel).'),
          type: z.string().optional().describe('Type d’incident pressenti (optionnel).'),
          limit: z.number().int().min(1).max(15).optional().describe('Nombre d’incidents similaires à retourner (défaut: 6).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleDiagnoseSimilarIncidents(session, args)),
    )
  }

  if (allowedTools.has('get_equipment_360')) {
    server.registerTool(
      'get_equipment_360',
      {
        title: 'Vue 360° Parc informatique & Climatisation',
        description:
          'Consulte les équipements informatiques et/ou climatiseurs avec leur affectation, statut, incidents liés (ouverts et historiques), maintenances programmées et niveau de risque calculé.',
        inputSchema: {
          query: z.string().optional().describe('Référence (INV-023, CLIM-05), désignation ou détenteur.'),
          category: z.enum(['all', 'informatique', 'climatisation']).optional().describe('Catégorie d’actifs (défaut: all).'),
          status: z.string().optional().describe('Filtrer par statut (ex: En panne, À traiter, En service).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleGetEquipment360(session, args)),
    )
  }

  if (allowedTools.has('get_toner_stock_status')) {
    server.registerTool(
      'get_toner_stock_status',
      {
        title: 'État du stock de cartouches & mouvements',
        description:
          'Vérifie les niveaux de stock de cartouches/toners, identifie les ruptures ou seuils bas, calcule des recommandations de réapprovisionnement et liste les mouvements récents (entrées/sorties).',
        inputSchema: {
          query: z.string().optional().describe('Référence toner (CF259A), modèle d’imprimante ou marque.'),
          onlyLowStock: z.boolean().optional().describe('Ne retourner que les cartouches sous le seuil minimum ou en rupture.'),
          includeRecentMovements: z.boolean().optional().describe('Inclure les mouvements récents (défaut: true).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleGetTonerStockStatus(session, args)),
    )
  }

  if (allowedTools.has('list_maintenances')) {
    server.registerTool(
      'list_maintenances',
      {
        title: 'Calendrier et suivi des maintenances',
        description:
          'Liste les interventions de maintenance préventive et corrective avec détection des maintenances échues/en retard ou à venir sur un horizon donné.',
        inputSchema: {
          status: z.string().optional().describe('Filtrer par statut (ex: Planifiée, À venir, Terminée).'),
          equipment: z.string().optional().describe('Filtrer par référence ou libellé d’équipement (ex: CLIM-05).'),
          onlyUpcomingOrOverdue: z.boolean().optional().describe('Ne garder que les maintenances en retard ou à venir.'),
          withinDays: z.number().int().min(1).max(365).optional().describe('Fenêtre en jours pour les maintenances à venir (défaut: 60).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleListMaintenances(session, args)),
    )
  }

  if (allowedTools.has('analyze_sonatel_invoices')) {
    server.registerTool(
      'analyze_sonatel_invoices',
      {
        title: 'Analyse financière des factures SONATEL',
        description:
          'Analyse exacte des factures SONATEL (rôles admin/finance uniquement) : cumul en FCFA, répartition par catégorie/période/statut, file de validation et détection d’anomalies (pics de montants ou doublons potentiels).',
        inputSchema: {
          category: z.string().optional().describe('Filtrer par catégorie (Téléphonie fixe, Internet, Téléphonie mobile...).'),
          status: z.string().optional().describe('Filtrer par statut (À valider, Traitée...).'),
          period: z.string().optional().describe('Filtrer par période ou année/mois (ex: Septembre 2026, 2026-10).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleAnalyzeSonatelInvoices(session, args)),
    )
  }

  if (allowedTools.has('search_personnel')) {
    server.registerTool(
      'search_personnel',
      {
        title: 'Répertoire du personnel AGETIP',
        description:
          'Recherche un collaborateur AGETIP par nom, e-mail, fonction ou service/direction, et croise avec les équipements qui lui sont affectés et ses incidents ouverts.',
        inputSchema: {
          query: z.string().optional().describe('Nom, prénom, e-mail ou fonction.'),
          department: z.string().optional().describe('Service ou direction.'),
          includeRelations: z.boolean().optional().describe('Inclure équipements affectés et incidents ouverts liés (défaut: true).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleSearchPersonnel(session, args)),
    )
  }

  if (allowedTools.has('search_knowledge_base')) {
    server.registerTool(
      'search_knowledge_base',
      {
        title: 'Recherche RAG dans les documents de référence',
        description:
          'Recherche hybride (BM25 + embeddings vectoriels Ollama si disponibles) dans les documents PDF, Word, Excel, Markdown et texte chargés dans la base documentaire AGETIP. Retourne les passages exacts avec nom du document et section.',
        inputSchema: {
          query: z.string().min(2).describe('Question ou mots-clés à chercher dans les procédures et documents internes.'),
          documentName: z.string().optional().describe('Limiter la recherche à un document spécifique.'),
          topK: z.number().int().min(1).max(12).optional().describe('Nombre maximal de passages pertinents (défaut: 6).'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true },
      },
      async args => toMcpToolResult(await handleSearchKnowledgeBase(session, args)),
    )
  }

  if (allowedTools.has('web_search')) {
    server.registerTool(
      'web_search',
      {
        title: 'Recherche technique Web externe',
        description:
          'Effectue une recherche Web technique en direct (Tavily ou DuckDuckGo / Wikipédia FR / SuperUser) lorsque les données internes AGETIP ne suffisent pas (ex: code erreur Windows/imprimante, commande réseau, documentation constructeur).',
        inputSchema: {
          query: z.string().min(2).describe('Requête de recherche technique claire et concise.'),
          maxResults: z.number().int().min(1).max(8).optional().describe('Nombre maximal de résultats (défaut: 5).'),
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async args => toMcpToolResult(await handleWebSearch(session, args)),
    )
  }

  if (allowedTools.has('propose_incident')) {
    server.registerTool(
      'propose_incident',
      {
        title: 'Proposer une nouvelle fiche d’incident (validation requise)',
        description:
          'Prépare un brouillon structuré et pré-rempli de fiche d’incident AGETIP (avec numéro INC-YYYY-XXXX auto-généré et technicien recommandé) soumis à la validation explicite de l’utilisateur dans l’interface. Ne modifie jamais la base sans confirmation.',
        inputSchema: {
          description: z.string().min(3).describe('Description claire de l’incident constaté.'),
          type: z.enum(['Réseau', 'Matériel', 'Logiciel', 'Messagerie', 'Climatisation', 'Autre']).describe('Catégorie d’incident.'),
          classification: z.enum(['Critique', 'Majeur', 'Mineur']).optional().describe('Niveau de criticité (défaut: Majeur).'),
          equipment: z.string().optional().describe('Équipement ou service concerné (ex: CLIM-05, INV-023, Réseau — Siège).'),
          reporter: z.string().optional().describe('Nom de la personne qui signale l’incident.'),
          assignee: z.string().optional().describe('Technicien recommandé (auto-déduit de l’historique si omis).'),
          cause: z.string().optional().describe('Cause pressentie ou identifiée.'),
          treatments: z.string().optional().describe('Premiers traitements proposés ou effectués.'),
          observations: z.string().optional().describe('Observations complémentaires.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      async args => toMcpToolResult(await handleProposeIncident(session, args)),
    )
  }

  if (allowedTools.has('propose_maintenance')) {
    server.registerTool(
      'propose_maintenance',
      {
        title: 'Proposer une intervention de maintenance (validation requise)',
        description:
          'Prépare une proposition d’intervention de maintenance (MAI-YYYY-XXX) pré-remplie, soumise à la validation explicite de l’utilisateur dans l’interface.',
        inputSchema: {
          designation: z.string().min(3).describe('Intitulé de l’intervention (ex: Maintenance préventive — CLIM-05).'),
          date: z.string().optional().describe('Date prévue au format YYYY-MM-DD (défaut: dans 3 jours).'),
          status: z.enum(['Planifiée', 'À venir', 'En cours', 'Terminée']).optional().describe('Statut initial (défaut: Planifiée).'),
          reason: z.string().optional().describe('Justification métier de la maintenance.'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      async args => toMcpToolResult(await handleProposeMaintenance(session, args)),
    )
  }

  if (allowedTools.has('propose_toner_movement')) {
    server.registerTool(
      'propose_toner_movement',
      {
        title: 'Proposer un mouvement de stock cartouches (validation requise)',
        description:
          'Prépare une proposition de mouvement de stock de cartouches (Entrée, Sortie ou Ajustement) avec calcul du stock projeté, soumise à la validation de l’utilisateur.',
        inputSchema: {
          tonerQuery: z.string().min(2).describe('Référence ou désignation de la cartouche (ex: CF259A, HP 59A).'),
          movement: z.enum(['Entrée', 'Sortie', 'Ajustement']).describe('Sens du mouvement.'),
          quantity: z.number().int().min(1).max(500).describe('Quantité d’unités.'),
          reason: z.string().min(2).describe('Motif ou service destinataire (ex: Service comptabilité, Commande fournisseur).'),
          date: z.string().optional().describe('Date YYYY-MM-DD (défaut: aujourd’hui).'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      },
      async args => toMcpToolResult(await handleProposeTonerMovement(session, args)),
    )
  }

  // ===================== RESOURCES =====================

  server.registerResource(
    'dashboard-summary',
    'agetip://dashboard/summary',
    {
      title: 'Synthèse du tableau de bord AGETIP',
      description: 'Instantané JSON des indicateurs clés de la plateforme AGETIP (filtré selon le rôle).',
      mimeType: 'application/json',
    },
    async uri => {
      const result = await handleGetDashboardOverview(session)
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(result.data, null, 2) }],
      }
    },
  )

  server.registerResource(
    'active-alerts',
    'agetip://alerts/active',
    {
      title: 'Alertes actives AGETIP',
      description: 'Liste consolidée des alertes prioritaires sur incidents, équipements, stocks et maintenances.',
      mimeType: 'application/json',
    },
    async uri => {
      const result = await handleGetPlatformAlerts(session, { includeMedium: true })
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(result.data, null, 2) }],
      }
    },
  )

  server.registerResource(
    'open-incidents',
    'agetip://incidents/open',
    {
      title: 'Incidents ouverts AGETIP',
      description: 'Toutes les fiches d’incidents actuellement ouvertes.',
      mimeType: 'application/json',
    },
    async uri => {
      const result = await handleSearchIncidents(session, { status: 'open', limit: 50 })
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(result.data, null, 2) }],
      }
    },
  )

  server.registerResource(
    'documents-catalog',
    'agetip://documents/catalog',
    {
      title: 'Catalogue des documents de référence',
      description: 'Métadonnées des procédures et documents indexés pour le RAG.',
      mimeType: 'application/json',
    },
    async uri => {
      const ws = await loadWorkspaceForSession(session)
      const catalog = ws.documents.map(doc => ({
        name: doc.name,
        type: doc.type,
        size: doc.size,
        uploadedAt: doc.uploadedAt,
        hasIndexedText: Boolean(doc.inlineText),
        indexedChars: doc.inlineText?.length ?? 0,
      }))
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify({ total: catalog.length, documents: catalog }, null, 2) }],
      }
    },
  )

  server.registerResource(
    'schema-roles',
    'agetip://schema/roles',
    {
      title: 'Matrice des rôles et modules AGETIP',
      description: 'Permissions RBAC actives pour la session MCP courante et liste des modules AGETIP.',
      mimeType: 'application/json',
    },
    async uri => {
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(
              {
                currentRole: session.role,
                capabilities: getRoleCapabilities(session.role),
                allowedTools: [...allowedTools],
                modules: moduleNames,
              },
              null,
              2,
            ),
          },
        ],
      }
    },
  )

  // ===================== PROMPTS =====================

  server.registerPrompt(
    'diagnose_incident',
    {
      title: 'Diagnostic guidé d’un incident IT',
      description: 'Guide structuré combinant incidents similaires, vue 360° de l’équipement et procédures internes.',
      argsSchema: {
        symptom: z.string().describe('Symptôme ou problème constaté.'),
        equipment: z.string().optional().describe('Référence ou nom de l’équipement concerné.'),
      },
    },
    async ({ symptom, equipment }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Effectue un diagnostic complet pour le problème suivant : "${symptom}"${equipment ? ` sur l’équipement "${equipment}"` : ''}.`,
              '1. Appelle `diagnose_similar_incidents` pour trouver les fiches passées similaires, leurs causes et les traitements qui ont fonctionné.',
              equipment ? `2. Appelle \`get_equipment_360\` sur "${equipment}" pour vérifier son état et ses maintenances.` : '2. Si un équipement est identifiable, vérifie son état avec `get_equipment_360`.',
              '3. Vérifie la base documentaire via `search_knowledge_base`.',
              '4. Synthétise un plan de dépannage numéroté en français en citant les numéros INC-xxxx et les sources internes.',
            ].join('\n'),
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'executive_report',
    {
      title: 'Synthèse de direction IT & Technique',
      description: 'Génère un bilan exécutif chiffré pour la direction AGETIP.',
      argsSchema: {
        year: z.string().optional().describe('Année ciblée (ex: 2026).'),
      },
    },
    async ({ year }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Rédige une note de synthèse de direction AGETIP${year ? ` pour l’année ${year}` : ''}.`,
              'Appelle `get_dashboard_overview`, `analyze_incidents` et `get_platform_alerts` (et `analyze_sonatel_invoices` si autorisé).',
              'Présente : 1) Indicateurs clés, 2) Points critiques à traiter immédiatement, 3) Tendances & temps moyen de résolution, 4) Recommandations prioritaires.',
            ].join('\n'),
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'audit_sonatel',
    {
      title: 'Audit des factures SONATEL',
      description: 'Contrôle des dépenses télécoms SONATEL, factures à valider et anomalies.',
      argsSchema: {
        period: z.string().optional().describe('Période ciblée (optionnelle).'),
      },
    },
    async ({ period }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Réalise un audit des factures SONATEL${period ? ` pour la période "${period}"` : ''}.`,
              'Appelle `analyze_sonatel_invoices` puis présente le cumul en FCFA, la répartition par catégorie, les factures en attente de validation et toute anomalie ou doublon détecté.',
            ].join('\n'),
          },
        },
      ],
    }),
  )

  server.registerPrompt(
    'maintenance_checkup',
    {
      title: 'Point préventif parc & maintenances',
      description: 'Revue des équipements à risque, climatisations critiques et maintenances à planifier.',
      argsSchema: {
        horizonDays: z.string().optional().describe('Horizon en jours (défaut: 30).'),
      },
    },
    async ({ horizonDays }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Fais un point complet sur la santé du parc informatique, de la climatisation et des maintenances (horizon ${horizonDays || '30'} jours).`,
              'Appelle `get_equipment_360`, `list_maintenances` et `get_toner_stock_status`. Identifie les équipements à risque élevé et propose les maintenances prioritaires.',
            ].join('\n'),
          },
        },
      ],
    }),
  )

  return server
}
