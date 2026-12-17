export const moduleNames = [
  'Incidents',
  'Factures SONATEL',
  'Cartouches (stock)',
  'Parc informatique',
  'Climatisation',
  'Maintenances',
] as const

export type ModuleName = (typeof moduleNames)[number]

export type UserRole = 'admin' | 'technician' | 'finance' | 'reader'

export type IncidentClassification = 'Critique' | 'Majeur' | 'Mineur'

export type Incident = {
  id: string
  reportedAt: string
  reporter: string
  classification: IncidentClassification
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

export type EditableRecord = {
  reference: string
  designation: string
} & Record<string, string>

export type OperationalData = Record<ModuleName, EditableRecord[]>

export type PersonnelRecord = {
  id: string
  name: string
  email: string
  position: string
  department: string
}

export type ReferenceDocument = {
  name: string
  size: number
  type: string
  path: string
  textPath?: string
  inlineText?: string
  storageMode?: 'storage' | 'firestore' | 'local'
  uploadedAt: string
}

export type WorkspaceSnapshot = {
  incidents: Incident[]
  operationalRecords: OperationalData
  tonerMovements: EditableRecord[]
  personnel: PersonnelRecord[]
  documents: ReferenceDocument[]
}

export type WebSourceLink = {
  title: string
  url: string
}

export type ToolTrace = {
  tool: string
  args: Record<string, unknown>
  ok: boolean
  summary: string
  durationMs: number
}

export type ActionProposal =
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

export type McpSessionContext = {
  role: UserRole
  userId?: string
  userEmail?: string
  userDisplayName?: string
  idToken?: string
  webSearchEnabled?: boolean
  snapshot?: Partial<WorkspaceSnapshot>
  proposals?: ActionProposal[]
  webSources?: WebSourceLink[]
}
