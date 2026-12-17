import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { getRoleCapabilities } from './rbac.js'
import {
  moduleNames,
  type EditableRecord,
  type Incident,
  type McpSessionContext,
  type ModuleName,
  type OperationalData,
  type PersonnelRecord,
  type ReferenceDocument,
  type WorkspaceSnapshot,
} from './types.js'

export const initialIncidents: Incident[] = [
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
]

export const operationalDefaults: OperationalData = {
  Incidents: [],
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
  Climatisation: [
    { reference: 'CLIM-01', designation: 'Bureau Direction', capacity: '18 000 BTU', status: 'Opérationnel' },
    { reference: 'CLIM-05', designation: 'Salle serveur 5', capacity: '24 000 BTU', status: 'À traiter' },
  ],
  Maintenances: [
    { reference: 'MAI-2026-041', designation: 'Maintenance préventive — CLIM-05', date: '2026-10-24', status: 'Planifiée' },
    { reference: 'MAI-2026-038', designation: 'Entretien climatisation — CLIM-01', date: '2026-10-20', status: 'À venir' },
  ],
}

export const initialTonerMovements: EditableRecord[] = [
  { reference: 'MVT-2026-014', designation: 'Sortie — Toner HP 59A noir', movement: 'Sortie', reason: 'Service comptabilité', quantity: '1', date: '2026-10-14' },
  { reference: 'MVT-2026-013', designation: 'Entrée — Toner Brother', movement: 'Entrée', reason: 'Commande fournisseur', quantity: '4', date: '2026-10-10' },
  { reference: 'MVT-2026-012', designation: 'Sortie — Toner HP 05A noir', movement: 'Sortie', reason: 'Direction générale', quantity: '1', date: '2026-10-07' },
]

export function emptyOperationalData(): OperationalData {
  return {
    Incidents: [],
    'Factures SONATEL': [],
    'Cartouches (stock)': [],
    'Parc informatique': [],
    Climatisation: [],
    Maintenances: [],
  }
}

export function createDefaultWorkspace(): WorkspaceSnapshot {
  return {
    incidents: initialIncidents.map(item => ({ ...item })),
    operationalRecords: {
      Incidents: [],
      'Factures SONATEL': operationalDefaults['Factures SONATEL'].map(item => ({ ...item })),
      'Cartouches (stock)': operationalDefaults['Cartouches (stock)'].map(item => ({ ...item })),
      'Parc informatique': operationalDefaults['Parc informatique'].map(item => ({ ...item })),
      Climatisation: operationalDefaults.Climatisation.map(item => ({ ...item })),
      Maintenances: operationalDefaults.Maintenances.map(item => ({ ...item })),
    },
    tonerMovements: initialTonerMovements.map(item => ({ ...item })),
    personnel: [],
    documents: [],
  }
}

function getLocalDataFilePath(): string {
  return resolve(process.env.AGETIP_DATA_FILE ?? '.agetip-data.json')
}

export class LocalWorkspaceStore {
  private state: WorkspaceSnapshot
  private persistPath: string
  private loaded = false

  constructor(persistPath = getLocalDataFilePath()) {
    this.persistPath = persistPath
    this.state = createDefaultWorkspace()
  }

  private ensureLoaded() {
    if (this.loaded) return
    this.loaded = true
    if (!existsSync(this.persistPath)) return
    try {
      const raw = readFileSync(this.persistPath, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<WorkspaceSnapshot>
      const defaults = createDefaultWorkspace()
      this.state = {
        incidents: Array.isArray(parsed.incidents) ? parsed.incidents : defaults.incidents,
        operationalRecords: {
          ...defaults.operationalRecords,
          ...(parsed.operationalRecords ?? {}),
        },
        tonerMovements: Array.isArray(parsed.tonerMovements) ? parsed.tonerMovements : defaults.tonerMovements,
        personnel: Array.isArray(parsed.personnel) ? parsed.personnel : [],
        documents: Array.isArray(parsed.documents) ? parsed.documents : [],
      }
    } catch (error) {
      console.warn(`Impossible de charger ${this.persistPath}, utilisation des valeurs par défaut.`, error)
    }
  }

  private persist() {
    try {
      const dir = dirname(this.persistPath)
      if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
      writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2), 'utf-8')
    } catch (error) {
      console.warn(`Impossible de sauvegarder ${this.persistPath}.`, error)
    }
  }

  getSnapshot(): WorkspaceSnapshot {
    this.ensureLoaded()
    return {
      incidents: this.state.incidents.map(item => ({ ...item })),
      operationalRecords: Object.fromEntries(
        moduleNames.map(mod => [mod, (this.state.operationalRecords[mod] ?? []).map(row => ({ ...row }))]),
      ) as OperationalData,
      tonerMovements: this.state.tonerMovements.map(item => ({ ...item })),
      personnel: this.state.personnel.map(item => ({ ...item })),
      documents: this.state.documents.map(item => ({ ...item })),
    }
  }

  getIncidents(): Incident[] {
    this.ensureLoaded()
    return this.state.incidents
  }

  setIncidents(next: Incident[]) {
    this.ensureLoaded()
    this.state.incidents = next
    this.persist()
  }

  getOperationalRecords(): OperationalData {
    this.ensureLoaded()
    return this.state.operationalRecords
  }

  setModuleRecords(moduleName: ModuleName, rows: EditableRecord[]) {
    this.ensureLoaded()
    this.state.operationalRecords[moduleName] = rows
    this.persist()
  }

  getTonerMovements(): EditableRecord[] {
    this.ensureLoaded()
    return this.state.tonerMovements
  }

  setTonerMovements(next: EditableRecord[]) {
    this.ensureLoaded()
    this.state.tonerMovements = next
    this.persist()
  }

  syncFromSnapshot(snapshot: Partial<WorkspaceSnapshot>) {
    this.ensureLoaded()
    if (Array.isArray(snapshot.incidents)) this.state.incidents = snapshot.incidents
    if (snapshot.operationalRecords) {
      for (const mod of moduleNames) {
        if (Array.isArray(snapshot.operationalRecords[mod])) {
          this.state.operationalRecords[mod] = snapshot.operationalRecords[mod]
        }
      }
    }
    if (Array.isArray(snapshot.tonerMovements)) this.state.tonerMovements = snapshot.tonerMovements
    if (Array.isArray(snapshot.personnel)) this.state.personnel = snapshot.personnel
    if (Array.isArray(snapshot.documents)) this.state.documents = snapshot.documents
    this.persist()
  }
}

export const localStore = new LocalWorkspaceStore()

// --- Firestore REST API Decoder (Zero service-account key; uses authenticated user's idToken) ---

type FirestoreValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { nullValue: null }
  | { timestampValue: string }
  | { mapValue: { fields?: Record<string, FirestoreValue> } }
  | { arrayValue: { values?: FirestoreValue[] } }

function decodeFirestoreValue(value: FirestoreValue | undefined): unknown {
  if (!value || typeof value !== 'object') return undefined
  if ('stringValue' in value) return value.stringValue
  if ('booleanValue' in value) return value.booleanValue
  if ('integerValue' in value) return Number(value.integerValue)
  if ('doubleValue' in value) return value.doubleValue
  if ('timestampValue' in value) return value.timestampValue
  if ('nullValue' in value) return null
  if ('arrayValue' in value) {
    return (value.arrayValue.values ?? []).map(item => decodeFirestoreValue(item))
  }
  if ('mapValue' in value) {
    const out: Record<string, unknown> = {}
    for (const [key, fieldVal] of Object.entries(value.mapValue.fields ?? {})) {
      out[key] = decodeFirestoreValue(fieldVal)
    }
    return out
  }
  return undefined
}

function toEditableRecord(value: unknown): EditableRecord | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.reference !== 'string' || typeof record.designation !== 'string') return null
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  ) as EditableRecord
}

export async function fetchWorkspaceFromFirestoreRest(
  projectId: string,
  idToken: string,
): Promise<WorkspaceSnapshot | null> {
  try {
    const incidents: Incident[] = []
    const operationalRecords = emptyOperationalData()
    const tonerMovements: EditableRecord[] = []
    const personnel: PersonnelRecord[] = []
    const documents: ReferenceDocument[] = []

    let pageToken = ''
    let pageCount = 0

    do {
      const url = new URL(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/app_records`,
      )
      url.searchParams.set('pageSize', '500')
      if (pageToken) url.searchParams.set('pageToken', pageToken)

      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(8_000),
      })
      if (!response.ok) return null

      const data = (await response.json()) as {
        documents?: Array<{ fields?: Record<string, FirestoreValue> }>
        nextPageToken?: string
      }

      for (const docItem of data.documents ?? []) {
        const decoded = decodeFirestoreValue({ mapValue: { fields: docItem.fields } }) as {
          record_type?: string
          payload?: Record<string, unknown>
        }
        const type = decoded?.record_type
        const payload = decoded?.payload
        if (!type || !payload || typeof payload !== 'object') continue

        if (type === 'incident' && typeof payload.id === 'string') {
          incidents.push(payload as unknown as Incident)
        } else if (type === 'toner_movement') {
          const rec = toEditableRecord(payload)
          if (rec) tonerMovements.push(rec)
        } else if (type === 'operational') {
          const mod = payload.module
          const rec = toEditableRecord(payload.record)
          if (typeof mod === 'string' && mod in operationalRecords && rec) {
            operationalRecords[mod as ModuleName].push(rec)
          }
        } else if (type === 'personnel' && typeof payload.id === 'string' && typeof payload.name === 'string') {
          personnel.push(payload as unknown as PersonnelRecord)
        } else if (type === 'document' && typeof payload.name === 'string' && typeof payload.path === 'string') {
          documents.push(payload as unknown as ReferenceDocument)
        }
      }

      pageToken = data.nextPageToken ?? ''
      pageCount += 1
    } while (pageToken && pageCount < 10)

    return { incidents, operationalRecords, tonerMovements, personnel, documents }
  } catch (error) {
    console.warn('Lecture Firestore REST échouée pour le serveur MCP.', error)
    return null
  }
}

export function applyRbacFilter(workspace: WorkspaceSnapshot, role: McpSessionContext['role']): WorkspaceSnapshot {
  const caps = getRoleCapabilities(role)
  return {
    incidents: workspace.incidents,
    operationalRecords: {
      ...workspace.operationalRecords,
      'Factures SONATEL': caps.canReadInvoices ? workspace.operationalRecords['Factures SONATEL'] : [],
    },
    tonerMovements: workspace.tonerMovements,
    personnel: workspace.personnel,
    documents: workspace.documents,
  }
}

export async function loadWorkspaceForSession(session: McpSessionContext): Promise<WorkspaceSnapshot> {
  // 1. Live snapshot provided by authenticated frontend (includes local/Firebase live state & extracted document text)
  if (session.snapshot) {
    const base = emptyOperationalData()
    const snapOp = session.snapshot.operationalRecords
    if (snapOp) {
      for (const mod of moduleNames) {
        if (Array.isArray(snapOp[mod])) base[mod] = snapOp[mod]
      }
    }
    const workspace: WorkspaceSnapshot = {
      incidents: Array.isArray(session.snapshot.incidents) ? session.snapshot.incidents : [],
      operationalRecords: base,
      tonerMovements: Array.isArray(session.snapshot.tonerMovements) ? session.snapshot.tonerMovements : [],
      personnel: Array.isArray(session.snapshot.personnel) ? session.snapshot.personnel : [],
      documents: Array.isArray(session.snapshot.documents) ? session.snapshot.documents : [],
    }
    return applyRbacFilter(workspace, session.role)
  }

  // 2. Live Firestore REST query using user's Firebase ID token (zero privileged keys needed)
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID?.trim() || process.env.FIREBASE_PROJECT_ID?.trim()
  if (session.idToken && projectId) {
    const remote = await fetchWorkspaceFromFirestoreRest(projectId, session.idToken)
    if (remote) {
      return applyRbacFilter(remote, session.role)
    }
  }

  // 3. Fallback to persistent local store (used by local dev mode & standalone stdio MCP clients)
  return applyRbacFilter(localStore.getSnapshot(), session.role)
}
