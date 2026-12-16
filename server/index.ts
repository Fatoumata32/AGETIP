import dotenv from 'dotenv'
import cors from 'cors'
import express from 'express'
import morgan from 'morgan'
import { z } from 'zod'

dotenv.config({ path: '.env.local' })

const app = express()
const port = Number(process.env.PORT ?? 4000)
const ollamaBaseUrl = (process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '')
const ollamaModel = process.env.OLLAMA_MODEL ?? 'qwen2.5:3b'
const firebaseApiKey = process.env.VITE_FIREBASE_API_KEY?.trim()
const tavilyApiKey = process.env.TAVILY_API_KEY?.trim()

app.use(cors())
app.use(express.json({ limit: '2mb' }))
app.use(morgan('dev'))

const assistantRequestSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['assistant', 'user']),
    content: z.string().trim().min(1).max(12_000),
  })).min(1).max(20),
  context: z.string().max(40_000).default(''),
  webSearch: z.boolean().default(false),
})

type WebSearchResult = {
  title: string
  url: string
  snippet: string
}

function stripHtml(value: string) {
  return value
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim()
}

async function searchWebForAssistant(rawQuery: string): Promise<WebSearchResult[]> {
  const query = rawQuery.replace(/\s+/g, ' ').trim().slice(0, 220)
  if (!query) return []

  // Optional full-web search via Tavily API when configured
  if (tavilyApiKey) {
    try {
      const response = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(8_000),
        body: JSON.stringify({
          api_key: tavilyApiKey,
          query,
          search_depth: 'basic',
          max_results: 5,
          include_answer: false,
        }),
      })
      if (response.ok) {
        const data = await response.json() as {
          results?: Array<{ title?: string; url?: string; content?: string }>
        }
        const results = (data.results ?? [])
          .filter(item => item.title && item.url && item.content)
          .slice(0, 5)
          .map(item => ({
            title: String(item.title).trim(),
            url: String(item.url).trim(),
            snippet: String(item.content).replace(/\s+/g, ' ').trim().slice(0, 550),
          }))
        if (results.length) return results
      }
    } catch (error) {
      console.warn('Échec de la recherche Tavily, bascule sur les API publiques.', error)
    }
  }

  // Zero-key official public JSON APIs (DuckDuckGo Instant Answer + Wikipedia FR + SuperUser IT)
  const results: WebSearchResult[] = []
  const headers = { 'User-Agent': 'AGETIP-Assistant/1.0' }

  const [ddgRes, wikiRes, seRes] = await Promise.allSettled([
    fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    }).then(r => r.ok ? r.json() as Promise<{
      Heading?: string
      AbstractText?: string
      AbstractURL?: string
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>
    }> : null),
    fetch(`https://fr.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=1&format=json&srlimit=3`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    }).then(r => r.ok ? r.json() as Promise<{
      query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> }
    }> : null),
    fetch(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&pagesize=3&q=${encodeURIComponent(query)}&site=superuser&accepted=True`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    }).then(r => r.ok ? r.json() as Promise<{
      items?: Array<{ title?: string; link?: string; tags?: string[]; is_answered?: boolean }>
    }> : null),
  ])

  if (ddgRes.status === 'fulfilled' && ddgRes.value) {
    const ddg = ddgRes.value
    if (ddg.AbstractText && ddg.AbstractURL) {
      results.push({
        title: ddg.Heading || 'DuckDuckGo',
        url: ddg.AbstractURL,
        snippet: stripHtml(ddg.AbstractText).slice(0, 450),
      })
    }
    for (const topic of (ddg.RelatedTopics ?? []).slice(0, 2)) {
      if (topic.Text && topic.FirstURL) {
        results.push({
          title: stripHtml(topic.Text).slice(0, 80),
          url: topic.FirstURL,
          snippet: stripHtml(topic.Text).slice(0, 350),
        })
      }
    }
  }

  if (wikiRes.status === 'fulfilled' && wikiRes.value?.query?.search) {
    for (const item of wikiRes.value.query.search.slice(0, 3)) {
      if (item.title && item.snippet) {
        results.push({
          title: `${item.title} — Wikipédia`,
          url: `https://fr.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, '_'))}`,
          snippet: stripHtml(item.snippet).slice(0, 400),
        })
      }
    }
  }

  if (seRes.status === 'fulfilled' && seRes.value?.items) {
    for (const item of seRes.value.items.slice(0, 2)) {
      if (item.title && item.link) {
        const tags = item.tags?.length ? ` (${item.tags.join(', ')})` : ''
        results.push({
          title: `${stripHtml(item.title)} — SuperUser`,
          url: item.link,
          snippet: `Discussion technique résolue sur SuperUser${tags}.`,
        })
      }
    }
  }

  const unique = [...new Map(results.map(item => [item.url, item])).values()]
  return unique.slice(0, 5)
}

type Incident = {
  id: string
  reportedAt: string
  reporter: string
  classification: 'Critique' | 'Majeur' | 'Mineur'
  type: string
  equipment: string
  description: string
  cause: string
  recordedBy: string
  assignee: string
  takenAt: string
  treatments: string
  closed: boolean
  closedAt: string
  observations: string
}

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
const tonerMovementSchema = z.object({
  reference: z.string().min(1),
  designation: z.string().min(1),
  movement: z.enum(['Entrée', 'Sortie', 'Ajustement']),
  reason: z.string().min(1),
  quantity: z.string().min(1),
  date: z.string().min(1),
})

const moduleNames = [
  'Incidents',
  'Factures SONATEL',
  'Cartouches (stock)',
  'Parc informatique',
  'Climatisation',
  'Maintenances',
] as const

type ModuleName = (typeof moduleNames)[number]

const initialIncidents: Incident[] = [
  { id: 'INC-2026-0028', reportedAt: '2026-10-15T03:40', reporter: 'Agent 4', classification: 'Mineur', type: 'Messagerie', equipment: 'Messagerie AGETIP', description: 'Messagerie inaccessible', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0016', reportedAt: '2026-10-03T04:40', reporter: 'Agent 15', classification: 'Mineur', type: 'Réseau', equipment: 'Réseau — Siège', description: 'Lenteur du poste', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0021', reportedAt: '2026-09-26T06:40', reporter: 'Agent 2', classification: 'Critique', type: 'Matériel', equipment: 'INV-023 — Écran Dell P2422H', description: 'Perte de connexion réseau', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0023', reportedAt: '2026-09-18T05:40', reporter: 'Agent 3', classification: 'Critique', type: 'Réseau', equipment: 'Réseau — Siège', description: 'Perte de connexion réseau', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0003', reportedAt: '2026-09-08T03:40', reporter: 'Agent 18', classification: 'Mineur', type: 'Climatisation', equipment: 'CLIM-05 — Salle serveur 5', description: 'Lenteur du poste', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0020', reportedAt: '2026-08-23T09:40', reporter: 'Agent 9', classification: 'Majeur', type: 'Messagerie', equipment: 'Messagerie AGETIP', description: 'Perte de connexion réseau', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0029', reportedAt: '2026-06-02T05:40', reporter: 'Agent 8', classification: 'Majeur', type: 'Logiciel', equipment: 'INV-023 — Écran Dell P2422H', description: 'Imprimante en panne', cause: '', recordedBy: 'Service informatique', assignee: 'Mme Ndiaye', takenAt: '2026-06-02T10:40', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0013', reportedAt: '2026-05-05T09:40', reporter: 'Agent 15', classification: 'Mineur', type: 'Matériel', equipment: 'INV-014 — HP ProBook', description: 'Clavier défectueux', cause: 'Usure', recordedBy: 'Service informatique', assignee: 'M. Diallo', takenAt: '2026-05-05T10:10', treatments: 'Remplacement du clavier', closed: true, closedAt: '2026-05-05T14:00', observations: '' },
  { id: 'INC-2026-0026', reportedAt: '2026-07-07T08:40', reporter: 'Agent 2', classification: 'Majeur', type: 'Réseau', equipment: 'Réseau — Siège', description: 'Connexion intermittente', cause: '', recordedBy: 'Service informatique', assignee: 'M. Ndiaye', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
  { id: 'INC-2026-0022', reportedAt: '2026-07-10T10:40', reporter: 'Agent 3', classification: 'Mineur', type: 'Logiciel', equipment: 'INV-008 — Dell OptiPlex', description: 'Mise à jour requise', cause: '', recordedBy: 'Service informatique', assignee: 'M. Diallo', takenAt: '', treatments: '', closed: false, closedAt: '', observations: '' },
] as const

const operationalDefaults = {
  'Factures SONATEL': [
    { reference: 'SON-2026-018', designation: 'Facture téléphonie fixe — siège', date: '2026-10-17', period: 'Septembre 2026', amount: '128000', category: 'Téléphonie fixe', status: 'À valider' },
    { reference: 'SON-2026-017', designation: 'Facture internet — liaison principale', date: '2026-10-14', period: 'Septembre 2026', amount: '45500', category: 'Internet', status: 'Traitée' },
    { reference: 'SON-2026-016', designation: 'Facture mobile — flotte professionnelle', date: '2026-10-09', period: 'Septembre 2026', amount: '299500', category: 'Téléphonie mobile', status: 'Traitée' },
  ],
  'Cartouches (stock)': [
    { reference: 'CF259A', designation: 'Toner HP 59A noir', compatibility: 'HP LaserJet M404', stock: '6', minimumStock: '2', status: 'OK' },
    { reference: 'CE505A', designation: 'Toner HP 05A noir', compatibility: 'HP LaserJet P2035', stock: '6', minimumStock: '2', status: 'OK' },
  ],
  'Parc informatique': [
    { reference: 'INV-023', designation: 'Écran Dell P2422H', holder: 'Service informatique', status: 'En service' },
    { reference: 'INV-014', designation: 'HP ProBook 450 G8', holder: 'A. Diop', status: 'En service' },
  ],
  'Climatisation': [
    { reference: 'CLIM-01', designation: 'Bureau Direction', capacity: '18 000 BTU', status: 'Opérationnel' },
    { reference: 'CLIM-05', designation: 'Salle serveur 5', capacity: '24 000 BTU', status: 'À traiter' },
  ],
  'Maintenances': [
    { reference: 'MAI-2026-041', designation: 'Maintenance préventive — CLIM-05', date: '2026-10-24', status: 'Planifiée' },
    { reference: 'MAI-2026-038', designation: 'Entretien climatisation — CLIM-01', date: '2026-10-20', status: 'À venir' },
  ],
} as const

let incidents: Incident[] = [...initialIncidents]
let operationalRecords: Record<ModuleName, Record<string, string>[]> = {
  'Incidents': [],
  'Factures SONATEL': [...(operationalDefaults['Factures SONATEL'] ?? [])],
  'Cartouches (stock)': [...(operationalDefaults['Cartouches (stock)'] ?? [])],
  'Parc informatique': [...(operationalDefaults['Parc informatique'] ?? [])],
  Climatisation: [...(operationalDefaults.Climatisation ?? [])],
  Maintenances: [...(operationalDefaults.Maintenances ?? [])],
}
let tonerMovements: Record<string, string>[] = [
  { reference: 'MVT-2026-014', designation: 'Sortie — Toner HP 59A noir', movement: 'Sortie', reason: 'Service comptabilité', quantity: '1', date: '2026-10-14' },
  { reference: 'MVT-2026-013', designation: 'Entrée — Toner Brother', movement: 'Entrée', reason: 'Commande fournisseur', quantity: '4', date: '2026-10-10' },
  { reference: 'MVT-2026-012', designation: 'Sortie — Toner HP 05A noir', movement: 'Sortie', reason: 'Direction générale', quantity: '1', date: '2026-10-07' },
]

const jsonResponse = <T,>(payload: T, status = 200) => ({
  status,
  payload,
})

app.get('/api/health', (_req, res) => {
  res.json(jsonResponse({ ok: true, timestamp: new Date().toISOString() }))
})

app.get('/api/assistant/health', async (_req, res) => {
  try {
    const response = await fetch(`${ollamaBaseUrl}/api/tags`, { signal: AbortSignal.timeout(5_000) })
    if (!response.ok) {
      res.status(503).json(jsonResponse({ status: 'unavailable', message: `Ollama a répondu avec le statut ${response.status}.` }, 503))
      return
    }

    const result = await response.json() as { models?: Array<{ name: string }> }
    const available = result.models?.some(model => model.name === ollamaModel || model.name.startsWith(`${ollamaModel}:`)) ?? false
    res.status(available ? 200 : 503).json(jsonResponse({
      status: available ? 'ready' : 'model_missing',
      model: ollamaModel,
      message: available ? 'Assistant local prêt.' : `Le modèle ${ollamaModel} n’est pas téléchargé dans Ollama.`,
    }, available ? 200 : 503))
  } catch (error) {
    console.error('Ollama est inaccessible.', error)
    res.status(503).json(jsonResponse({ status: 'unavailable', message: 'Ollama est inaccessible sur le serveur local.' }, 503))
  }
})

app.post('/api/assistant/chat', async (req, res) => {
  if (firebaseApiKey) {
    const authorization = req.get('authorization')
    const idToken = authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
    if (!idToken) {
      res.status(401).json(jsonResponse({ message: 'Connectez-vous pour utiliser l’assistant.' }, 401))
      return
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
        res.status(401).json(jsonResponse({ message: 'La session Firebase a expiré. Reconnectez-vous.' }, 401))
        return
      }
      const authPayload = await authResponse.json() as { users?: Array<{ localId?: string }> }
      if (!authPayload.users?.length) {
        res.status(401).json(jsonResponse({ message: 'La session Firebase a expiré. Reconnectez-vous.' }, 401))
        return
      }
    } catch (error) {
      console.error('Impossible de vérifier la session Firebase pour l’assistant.', error)
      res.status(503).json(jsonResponse({ message: 'Le service d’authentification est temporairement inaccessible.' }, 503))
      return
    }
  }

  const parsed = assistantRequestSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Message assistant invalide.', issues: parsed.error.issues }, 400))
    return
  }

  const lastUserMessage = [...parsed.data.messages].reverse().find(message => message.role === 'user')?.content ?? ''
  const webResults = parsed.data.webSearch && lastUserMessage
    ? await searchWebForAssistant(lastUserMessage)
    : []
  const webContext = webResults.length
    ? `=== RÉSULTATS DE RECHERCHE WEB EN DIRECT ===\n` +
      webResults.map((item, idx) => `[Web ${idx + 1}] ${item.title} (${item.url})\n${item.snippet}`).join('\n\n')
    : ''

  const systemPrompt = [
    'Tu es l’assistant interne AGETIP, spécialisé en assistance informatique, analyse des incidents et procédures de travail.',
    'Réponds dans la langue utilisée par la personne; utilise un français professionnel et naturel si elle écrit en français.',
    'Commence par la réponse utile, sans formule d’accueil ni répétition de la question. Sois concis, précis et chaleureux.',
    'Tu as accès en direct aux données de la plateforme AGETIP (fiches d’incidents de l’année et historique avec causes, types, traitements/solutions et temps de résolution, parc informatique, climatisation, factures SONATEL, stock de cartouches, maintenances, personnel) ainsi qu’aux documents de référence indexés.',
    'Quand on te demande comment régler un problème ou d’analyser des incidents, appuie-toi en priorité sur les fiches d’incidents résolues similaires : cite leur numéro (ex. INC-2026-xxxx), la cause identifiée, les traitements qui ont fonctionné et le temps de résolution moyen/observé.',
    'Pour un dépannage, donne des étapes numérotées faciles à suivre et explique brièvement les vérifications. Pose une question ciblée si une information indispensable manque.',
    'Signale clairement tout risque avant une action qui peut supprimer des données, interrompre un service ou modifier une configuration importante. Ne demande jamais de communiquer un mot de passe ou une clé secrète.',
    'Distingue toujours les faits issus des données/documents internes AGETIP des informations issues de la recherche Web. N’invente ni incident, ni chiffre, ni procédure officielle absente du contexte.',
    'Privilégie des paragraphes courts et des listes quand elles aident. Évite les longues introductions et les répétitions.',
    parsed.data.context ? `Données plateforme AGETIP et contexte documentaire:\n${parsed.data.context}` : '',
    webContext,
  ].filter(Boolean).join('\n\n')

  try {
    const response = await fetch(`${ollamaBaseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(90_000),
      body: JSON.stringify({
        model: ollamaModel,
        stream: false,
        messages: [
          { role: 'system', content: systemPrompt },
          ...parsed.data.messages,
        ],
      }),
    })

    if (!response.ok) {
      const details = await response.text()
      console.error(`Erreur Ollama (${response.status}): ${details.slice(0, 500)}`)
      res.status(502).json(jsonResponse({ message: `Ollama n’a pas pu générer de réponse (statut ${response.status}).` }, 502))
      return
    }

    const result = await response.json() as { message?: { content?: string } }
    const answer = result.message?.content?.trim()
    if (!answer) {
      res.status(502).json(jsonResponse({ message: 'Ollama a renvoyé une réponse vide.' }, 502))
      return
    }

    res.json(jsonResponse({
      answer,
      webSources: webResults.map(({ title, url }) => ({ title, url })),
    }))
  } catch (error) {
    console.error('Échec de la requête vers Ollama.', error)
    res.status(503).json(jsonResponse({ message: 'Ollama est inaccessible ou a dépassé le délai autorisé.' }, 503))
  }
})

app.get('/api/incidents', (_req, res) => {
  res.json(jsonResponse(incidents))
})

app.post('/api/incidents', (req, res) => {
  const parsed = incidentSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid incident payload', issues: parsed.error.issues }, 400))
    return
  }

  incidents = [...incidents, parsed.data]
  res.status(201).json(jsonResponse(parsed.data, 201))
})

app.get('/api/operational-records', (_req, res) => {
  res.json(jsonResponse(operationalRecords))
})

app.get('/api/operational-records/:module', (req, res) => {
  const moduleName = req.params.module as ModuleName
  if (!moduleNames.includes(moduleName)) {
    res.status(404).json(jsonResponse({ message: 'Module introuvable' }, 404))
    return
  }

  res.json(jsonResponse(operationalRecords[moduleName] ?? []))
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

  const next = [...(operationalRecords[moduleName] ?? []), parsed.data]
  operationalRecords[moduleName] = next
  res.status(201).json(jsonResponse(parsed.data, 201))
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

  const rows = [...(operationalRecords[moduleName] ?? [])]
  const index = rows.findIndex((row) => row.reference === reference)
  if (index === -1) {
    res.status(404).json(jsonResponse({ message: 'Record not found' }, 404))
    return
  }

  rows[index] = parsed.data
  operationalRecords[moduleName] = rows
  res.json(jsonResponse(parsed.data))
})

app.delete('/api/operational-records/:module/:reference', (req, res) => {
  const moduleName = req.params.module as ModuleName
  const reference = req.params.reference
  if (!moduleNames.includes(moduleName)) {
    res.status(404).json(jsonResponse({ message: 'Module introuvable' }, 404))
    return
  }

  const rows = [...(operationalRecords[moduleName] ?? [])]
  const next = rows.filter((row) => row.reference !== reference)
  if (next.length === rows.length) {
    res.status(404).json(jsonResponse({ message: 'Record not found' }, 404))
    return
  }

  operationalRecords[moduleName] = next
  res.status(204).send()
})

app.get('/api/toner-movements', (_req, res) => {
  res.json(jsonResponse(tonerMovements))
})

app.post('/api/toner-movements', (req, res) => {
  const parsed = tonerMovementSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid toner movement payload', issues: parsed.error.issues }, 400))
    return
  }

  tonerMovements = [parsed.data, ...tonerMovements]
  res.status(201).json(jsonResponse(parsed.data, 201))
})

app.put('/api/toner-movements/:reference', (req, res) => {
  const reference = req.params.reference
  const parsed = tonerMovementSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid toner movement payload', issues: parsed.error.issues }, 400))
    return
  }

  const index = tonerMovements.findIndex((item) => item.reference === reference)
  if (index === -1) {
    res.status(404).json(jsonResponse({ message: 'Movement not found' }, 404))
    return
  }

  tonerMovements[index] = parsed.data
  res.json(jsonResponse(parsed.data))
})

app.delete('/api/toner-movements/:reference', (req, res) => {
  const reference = req.params.reference
  const before = tonerMovements.length
  tonerMovements = tonerMovements.filter((item) => item.reference !== reference)
  if (tonerMovements.length === before) {
    res.status(404).json(jsonResponse({ message: 'Movement not found' }, 404))
    return
  }

  res.status(204).send()
})

app.put('/api/incidents/:id', (req, res) => {
  const { id } = req.params
  const parsed = incidentSchema.safeParse(req.body)
  if (!parsed.success) {
    res.status(400).json(jsonResponse({ message: 'Invalid incident payload', issues: parsed.error.issues }, 400))
    return
  }

  const index = incidents.findIndex((incident) => incident.id === id)
  if (index === -1) {
    res.status(404).json(jsonResponse({ message: 'Incident not found' }, 404))
    return
  }

  incidents[index] = parsed.data
  res.json(jsonResponse(parsed.data))
})

app.delete('/api/incidents/:id', (req, res) => {
  const { id } = req.params
  const before = incidents.length
  incidents = incidents.filter((incident) => incident.id !== id)
  if (incidents.length === before) {
    res.status(404).json(jsonResponse({ message: 'Incident not found' }, 404))
    return
  }

  res.status(204).send()
})

app.get('/api/modules', (_req, res) => {
  res.json(jsonResponse(moduleNames))
})

app.use((_req, res) => {
  res.status(404).json(jsonResponse({ message: 'Route inconnue' }, 404))
})

app.listen(port, () => {
  console.log(`Backend AGETIP running on http://localhost:${port}`)
})
