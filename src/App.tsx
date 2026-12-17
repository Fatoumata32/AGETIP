import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react'
import {
  Activity, AirVent, AlertTriangle, ArrowDownToLine, ArrowUpRight, Bell, BookOpenText, Boxes, CalendarDays,
  Check, CheckCheck, ChevronDown, ChevronRight, CloudUpload, Computer, Cpu, ExternalLink, Eye, EyeOff, FileChartColumn, FileText,
  Filter, Globe, Home, KeyRound, LogOut, Menu, Monitor, Pencil, Plus, Printer, Search, Settings, ShieldCheck, UserRound, UsersRound,
  Snowflake, Sparkles, Upload, Wrench, X, Zap,
} from 'lucide-react'
import { initialIncidents, incidentTypes, modules, type Incident, type ModuleName, type ReportFormat } from './types'
import {
  apiRequest,
  askLocalAssistant,
  getApiBaseUrl,
  type AssistantActionProposal,
  type AssistantResponseMeta,
  type AssistantToolTrace,
  type WebSourceLink,
} from './lib/persistence'
import { auth, isFirebaseConfigured } from './lib/firebase'
import {
  ADMIN_EMAIL,
  deleteReferenceDocument,
  emptyOperationalData,
  ensureUserProfile,
  findDocumentContext,
  getReferenceDocumentUrl,
  importLocalWorkspaceData,
  loadReferenceDocuments,
  loadWorkspaceData,
  loadUserRecord,
  saveUserRecord,
  saveIncidents as saveIncidentsToFirebase,
  saveOperationalModule as saveOperationalModuleToFirebase,
  saveTonerMovements as saveTonerMovementsToFirebase,
  submitPasswordResetRequest,
  subscribePendingPasswordResetRequests,
  subscribePersonnel,
  subscribeWorkspaceData,
  updateUserProfileName,
  uploadReferenceDocument,
  type PasswordResetRequestRecord,
  type PersonnelRecord,
  type ReferenceDocument,
} from './lib/firebaseData'
import { buildRoutedAssistantContext } from './lib/assistantContext'
import { extractReferenceText } from './lib/documentText'
import {
  browserLocalPersistence,
  browserSessionPersistence,
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
  verifyBeforeUpdateEmail,
  verifyPasswordResetCode,
  type User,
} from 'firebase/auth'
import type { ReportSection } from './reportTypes'
import { analyzeReport, type ReportAnalysis } from './reportAnalysis'
import { printIncidentSheet } from './incidentPrint'
import InvoiceImportDialog from './InvoiceImportDialog'
import IncidentImportDialog from './IncidentImportDialog'
import type { IncidentImportCandidate } from './incidentImport'
import { invoicePeriodKey, invoicePeriodLabel, type InvoiceImportCandidate } from './invoiceImport'
import PersonnelDirectory, { readLocalPersonnel } from './PersonnelDirectory'
import PasswordResetRequests from './PasswordResetRequests'
import CommandPalette from './CommandPalette'
import UserRoleManager from './UserRoleManager'

type Section = 'Tableau de bord' | ModuleName | 'Personnel' | 'Rapports' | 'Assistant IA' | 'Documents et outils' | 'Administration' | 'Paramètres'
type ReportType = 'Rapport général' | 'Factures SONATEL' | 'Incidents' | 'Cartouches (stock)' | 'Parc informatique' | 'Climatiseurs' | 'Maintenances' | 'Rapport consolidé'
type Frequency = 'Journalier' | 'Hebdomadaire' | 'Mensuel' | 'Trimestriel' | 'Semestriel' | 'Annuel' | 'Période personnalisée'
type EditableRecord = { reference: string; designation: string } & Record<string, string>
type RecordEditorState = { module: ModuleName; collection: 'module' | 'movements'; record: EditableRecord; originalReference?: string }
type UserProfile = { name: string; email: string; jobTitle: string }
type ChatMessage = {
  role: 'assistant' | 'user'
  text: string
  sources?: string[]
  webSources?: WebSourceLink[]
  toolTraces?: AssistantToolTrace[]
  proposals?: AssistantActionProposal[]
  meta?: AssistantResponseMeta
}
type AppNotification = { id: string; module: Section; title: string; detail: string; tone: 'warning' | 'danger' | 'info' }
const defaultProfile: UserProfile = { name: 'Administrateur AGETIP', email: 'admin@agetip.sn', jobTitle: 'Administrateur' }

const startRecords = [
  { reference: 'CF259A', designation: 'Toner HP 59A noir', compatibility: 'HP LaserJet M404', stock: '6', status: 'OK' },
  { reference: 'CE505A', designation: 'Toner HP 05A noir', compatibility: 'HP LaserJet P2035', stock: '6', status: 'OK' },
  { reference: 'TN-2420', designation: 'Toner Brother', compatibility: 'Brother HL-L2350', stock: '6', status: 'OK' },
  { reference: 'CF410X', designation: 'Toner HP 410X noir', compatibility: 'HP Color M452', stock: '6', status: 'OK' },
]
const devices = [
  { reference: 'INV-023', designation: 'Écran Dell P2422H', holder: 'Service informatique', status: 'En service' },
  { reference: 'INV-014', designation: 'HP ProBook 450 G8', holder: 'A. Diop', status: 'En service' },
  { reference: 'INV-008', designation: 'Dell OptiPlex 7090', holder: 'M. Diallo', status: 'En panne' },
  { reference: 'INV-031', designation: 'Imprimante HP LaserJet', holder: 'Comptabilité', status: 'En service' },
]
const airConditioners = [
  { reference: 'CLIM-01', designation: 'Bureau Direction', capacity: '18 000 BTU', status: 'Opérationnel' },
  { reference: 'CLIM-05', designation: 'Salle serveur 5', capacity: '24 000 BTU', status: 'À traiter' },
  { reference: 'CLIM-08', designation: 'Salle de réunion', capacity: '18 000 BTU', status: 'Opérationnel' },
  { reference: 'CLIM-09', designation: 'Bureau informatique', capacity: '12 000 BTU', status: 'Opérationnel' },
]
const maintenanceRecords = [
  { reference: 'MAI-2026-041', designation: 'Maintenance préventive — CLIM-05', date: '24/10/2026', status: 'Planifiée' },
  { reference: 'MAI-2026-038', designation: 'Entretien climatisation — CLIM-01', date: '20/10/2026', status: 'À venir' },
  { reference: 'MAI-2026-035', designation: 'Révision parc informatique', date: '16/10/2026', status: 'Terminée' },
  { reference: 'MAI-2026-032', designation: 'Contrôle onduleur salle serveur', date: '12/10/2026', status: 'Terminée' },
]
const invoices = [
  { reference: 'SON-2026-018', designation: 'Facture téléphonie fixe — siège', date: '2026-10-17', period: 'Septembre 2026', amount: 128000, category: 'Téléphonie fixe', status: 'À valider' },
  { reference: 'SON-2026-017', designation: 'Facture internet — liaison principale', date: '2026-10-14', period: 'Septembre 2026', amount: 45500, category: 'Internet', status: 'Traitée' },
  { reference: 'SON-2026-016', designation: 'Facture mobile — flotte professionnelle', date: '2026-10-09', period: 'Septembre 2026', amount: 299500, category: 'Téléphonie mobile', status: 'Traitée' },
  { reference: 'SON-2026-015', designation: 'Facture téléphonie fixe — siège', date: '2026-09-14', period: 'Août 2026', amount: 121000, category: 'Téléphonie fixe', status: 'Traitée' },
  { reference: 'SON-2026-014', designation: 'Facture internet — liaison principale', date: '2026-09-12', period: 'Août 2026', amount: 45500, category: 'Internet', status: 'Traitée' },
  { reference: 'SON-2026-013', designation: 'Facture mobile — flotte professionnelle', date: '2026-09-08', period: 'Août 2026', amount: 286000, category: 'Téléphonie mobile', status: 'Traitée' },
]
const initialOperationalRecords: Record<ModuleName, EditableRecord[]> = {
  'Factures SONATEL': invoices.map(item => ({ reference: item.reference, designation: item.designation, date: item.date, period: item.period, amount: String(item.amount), category: item.category, status: item.status })),
  'Incidents': [],
  'Cartouches (stock)': startRecords.map(item => ({ reference: item.reference, designation: item.designation, compatibility: item.compatibility, stock: item.stock, minimumStock: '2', status: item.status })),
  'Parc informatique': devices.map(item => ({ reference: item.reference, designation: item.designation, holder: item.holder, status: item.status })),
  'Climatisation': airConditioners.map(item => ({ reference: item.reference, designation: item.designation, capacity: item.capacity, status: item.status })),
  'Maintenances': maintenanceRecords.map(item => {
    const [day, month, year] = item.date.split('/')
    return { reference: item.reference, designation: item.designation, date: `${year}-${month}-${day}`, status: item.status }
  }),
}
const initialTonerMovements: EditableRecord[] = [
  { reference: 'MVT-2026-014', designation: 'Sortie — Toner HP 59A noir', movement: 'Sortie', reason: 'Service comptabilité', quantity: '1', date: '2026-10-14' },
  { reference: 'MVT-2026-013', designation: 'Entrée — Toner Brother', movement: 'Entrée', reason: 'Commande fournisseur', quantity: '4', date: '2026-10-10' },
  { reference: 'MVT-2026-012', designation: 'Sortie — Toner HP 05A noir', movement: 'Sortie', reason: 'Direction générale', quantity: '1', date: '2026-10-07' },
]
const recordLabels: Record<string, string> = {
  reference: 'Référence', designation: 'Désignation', date: 'Date', period: 'Période facturée', amount: 'Montant (FCFA)',
  category: 'Catégorie', status: 'Statut / état', compatibility: 'Compatibilité', stock: 'Quantité en stock',
  minimumStock: 'Seuil minimum', holder: 'Affectation', capacity: 'Capacité', movement: 'Type de mouvement',
  reason: 'Motif / bénéficiaire', quantity: 'Quantité',
}

function localDateTimeValue(date = new Date()) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function localDateValue(date = new Date()) {
  return localDateTimeValue(date).slice(0, 10)
}

const navGroups = [
  { label: '', items: [{ name: 'Tableau de bord' as Section, icon: Home }] },
  { label: 'Modules', items: [
    { name: 'Personnel' as Section, icon: UsersRound },
    { name: 'Factures SONATEL' as Section, icon: FileText },
    { name: 'Incidents' as Section, icon: AlertTriangle },
    { name: 'Cartouches (stock)' as Section, icon: Boxes },
    { name: 'Parc informatique' as Section, icon: Monitor },
    { name: 'Climatisation' as Section, icon: Snowflake },
    { name: 'Maintenances' as Section, icon: Wrench },
  ] },
  { label: 'Outils', items: [
    { name: 'Rapports' as Section, icon: FileChartColumn },
    { name: 'Assistant IA' as Section, icon: Sparkles },
    { name: 'Documents et outils' as Section, icon: BookOpenText },
  ] },
]

const reportTypes: ReportType[] = ['Rapport général', 'Factures SONATEL', 'Incidents', 'Cartouches (stock)', 'Parc informatique', 'Climatiseurs', 'Maintenances', 'Rapport consolidé']
const frequencies: Frequency[] = ['Journalier', 'Hebdomadaire', 'Mensuel', 'Trimestriel', 'Semestriel', 'Annuel', 'Période personnalisée']
const reportsModules = [...modules]
const emptyIncident = (): Incident => ({
  id: `INC-${new Date().getFullYear()}-${String(Date.now()).slice(-4)}`,
  reportedAt: localDateTimeValue(),
  reporter: '',
  classification: 'Mineur',
  type: 'Réseau',
  equipment: '',
  description: '',
  cause: '',
  recordedBy: 'Service informatique',
  assignee: '',
  takenAt: '',
  treatments: '',
  closed: false,
  closedAt: '',
  observations: '',
})
function readStoredIncidents(): Incident[] {
  try {
    const saved = localStorage.getItem('agetip-incidents')
    return saved ? JSON.parse(saved) as Incident[] : initialIncidents
  } catch (error) {
    console.error('Les incidents enregistrés localement sont illisibles.', error)
    return initialIncidents
  }
}

function readStoredOperationalRecords(): Record<ModuleName, EditableRecord[]> {
  try {
    const saved = localStorage.getItem('agetip-operational-records')
    if (!saved) return initialOperationalRecords
    const parsed = JSON.parse(saved) as Partial<Record<ModuleName, unknown>>
    return Object.fromEntries(modules.map(name => {
      const rows = parsed[name]
      const valid = Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && typeof row.reference === 'string' && typeof row.designation === 'string' && Object.values(row).every(value => typeof value === 'string'))
      return [name, valid ? rows : initialOperationalRecords[name]]
    })) as Record<ModuleName, EditableRecord[]>
  } catch (error) {
    console.error('Les enregistrements opérationnels locaux sont illisibles.', error)
    return initialOperationalRecords
  }
}

function readStoredTonerMovements(): EditableRecord[] {
  try {
    const saved = localStorage.getItem('agetip-toner-movements')
    if (!saved) return initialTonerMovements
    const rows = JSON.parse(saved) as unknown
    return Array.isArray(rows) && rows.every(row => row && typeof row === 'object' && typeof row.reference === 'string' && typeof row.designation === 'string' && Object.values(row).every(value => typeof value === 'string'))
      ? rows
      : initialTonerMovements
  } catch (error) {
    console.error('Les mouvements de cartouches locaux sont illisibles.', error)
    return initialTonerMovements
  }
}

function readStoredProfile(): UserProfile {
  try {
    const saved = localStorage.getItem('agetip-profile')
    if (!saved) return defaultProfile
    const profile = JSON.parse(saved) as Partial<UserProfile>
    return {
      name: typeof profile.name === 'string' ? profile.name : defaultProfile.name,
      email: typeof profile.email === 'string' ? profile.email : defaultProfile.email,
      jobTitle: typeof profile.jobTitle === 'string' ? profile.jobTitle : defaultProfile.jobTitle,
    }
  } catch (error) {
    console.error('Le profil local est illisible.', error)
    return defaultProfile
  }
}

function readSeenNotifications(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem('agetip-seen-notifications') ?? '[]') as unknown
    return Array.isArray(saved) && saved.every(item => typeof item === 'string') ? saved : []
  } catch (error) {
    console.error('Les préférences locales de notifications sont illisibles.', error)
    return []
  }
}

function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(part => part[0]?.toLocaleUpperCase('fr-FR') ?? '').join('') || 'AG'
}

function dateLabel(date: Date) {
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
}

function periodRange(frequency: Frequency, reference: string, customStart: string, customEnd: string) {
  const date = new Date(`${reference}T12:00:00`)
  const start = new Date(date)
  const end = new Date(date)
  if (frequency === 'Période personnalisée') return { start: customStart, end: customEnd }
  if (frequency === 'Journalier') return { start: reference, end: reference }
  if (frequency === 'Hebdomadaire') {
    const mondayOffset = (date.getDay() + 6) % 7
    start.setDate(date.getDate() - mondayOffset)
    end.setDate(start.getDate() + 6)
  } else if (frequency === 'Mensuel') {
    start.setDate(1)
    end.setMonth(date.getMonth() + 1, 0)
  } else if (frequency === 'Trimestriel') {
    const quarter = Math.floor(date.getMonth() / 3)
    start.setMonth(quarter * 3, 1)
    end.setMonth(quarter * 3 + 3, 0)
  } else if (frequency === 'Semestriel') {
    const half = date.getMonth() < 6 ? 0 : 1
    start.setMonth(half * 6, 1)
    end.setMonth(half * 6 + 6, 0)
  } else {
    start.setMonth(0, 1)
    end.setMonth(11, 31)
  }
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }
}

function Workspace({ user }: { user: User | null }) {
  const isRemote = Boolean(user && isFirebaseConfigured)
  const [dataReady, setDataReady] = useState(!isRemote)
  const [section, setSection] = useState<Section>('Tableau de bord')
  const [incidents, setIncidents] = useState<Incident[]>(readStoredIncidents)
  const [operationalRecords, setOperationalRecords] = useState<Record<ModuleName, EditableRecord[]>>(readStoredOperationalRecords)
  const [tonerMovements, setTonerMovements] = useState<EditableRecord[]>(readStoredTonerMovements)
  const [personnel, setPersonnel] = useState<PersonnelRecord[]>(readLocalPersonnel)
  const [personnelFilter, setPersonnelFilter] = useState('')
  const [commandOpen, setCommandOpen] = useState(false)
  const [viewMode, setViewMode] = useState<'admin' | 'user'>('admin')
  const [pendingResetRequests, setPendingResetRequests] = useState<PasswordResetRequestRecord[]>([])
  const [referenceDocuments, setReferenceDocuments] = useState<ReferenceDocument[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('agetip-reference-documents') ?? '[]') as unknown
      return Array.isArray(saved) ? saved as ReferenceDocument[] : []
    } catch {
      return []
    }
  })
  const [uploadingDocs, setUploadingDocs] = useState(false)
  const [assistantDragActive, setAssistantDragActive] = useState(false)
  const [liveSyncStatus, setLiveSyncStatus] = useState<'live' | 'syncing' | 'local'>(isRemote ? 'syncing' : 'local')
  const [selectedIncident, setSelectedIncident] = useState<Incident | null>(null)
  const [recordEditor, setRecordEditor] = useState<RecordEditorState | null>(null)
  const [invoiceImportOpen, setInvoiceImportOpen] = useState(false)
  const [incidentImportOpen, setIncidentImportOpen] = useState(false)
  const [profile, setProfile] = useState<UserProfile>(() => user
    ? {
        name: String(user.displayName || user.email || defaultProfile.name),
        email: user.email ?? '',
        jobTitle: 'Utilisateur connecté',
      }
    : readStoredProfile())
  const [profileDraft, setProfileDraft] = useState<UserProfile>(() => user
    ? {
        name: String(user.displayName || user.email || defaultProfile.name),
        email: user.email ?? '',
        jobTitle: 'Utilisateur connecté',
      }
    : readStoredProfile())
  const [profileOpen, setProfileOpen] = useState(false)
  const [logoutConfirm, setLogoutConfirm] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [seenNotifications, setSeenNotifications] = useState<string[]>(readSeenNotifications)
  const [incidentSearch, setIncidentSearch] = useState('')
  const [incidentStatus, setIncidentStatus] = useState('Tous les statuts')
  const [incidentType, setIncidentType] = useState('Tous les types')
  const [incidentStart, setIncidentStart] = useState('')
  const [incidentEnd, setIncidentEnd] = useState('')
  const [reportType, setReportType] = useState<ReportType>('Rapport général')
  const [frequency, setFrequency] = useState<Frequency>('Mensuel')
  const [referenceDate, setReferenceDate] = useState(localDateValue)
  const [customStart, setCustomStart] = useState(() => `${localDateValue().slice(0, 7)}-01`)
  const [customEnd, setCustomEnd] = useState(localDateValue)
  const [chosenModules, setChosenModules] = useState<ModuleName[]>(reportsModules)
  const [includedSections, setIncludedSections] = useState<ReportSection[]>(['Indicateurs clés', 'Graphiques', 'Répartitions détaillées', 'Détail des enregistrements', 'Conclusions'])
  const [previewReady, setPreviewReady] = useState(false)
  const [reportFormat, setReportFormat] = useState<ReportFormat>('PDF')
  const [search, setSearch] = useState('')
  const [notice, setNotice] = useState('')
  const [localMigrationRunning, setLocalMigrationRunning] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [stockTab, setStockTab] = useState<'Stock' | 'Mouvements de cartouches'>('Stock')
  const [chat, setChat] = useState<ChatMessage[]>([
    { role: 'assistant', text: 'Bonjour ! Je suis l’assistant AGETIP propulsé par le serveur MCP. Posez une question sur les incidents, le parc, les stocks, les maintenances, les factures ou vos documents — ou demandez-moi de préparer une fiche d’incident.' },
  ])
  const [chatInput, setChatInput] = useState('')
  const [assistantLoading, setAssistantLoading] = useState(false)
  const [assistantStatus, setAssistantStatus] = useState('Vérification du serveur MCP…')
  const [assistantToolsCount, setAssistantToolsCount] = useState<number | null>(null)
  const [assistantWebSearch, setAssistantWebSearch] = useState(false)
  const [proposalStates, setProposalStates] = useState<Record<string, 'applied' | 'dismissed'>>({})

  useEffect(() => {
    let active = true
    void fetch(`${getApiBaseUrl()}/assistant/health`)
      .then(async response => {
        const result = await response.json() as {
          payload?: { message?: string; mcp?: { toolsCount?: number } }
        }
        if (active) {
          setAssistantStatus(result.payload?.message ?? (response.ok ? 'Serveur MCP & IA prêts.' : 'Ollama indisponible (MCP actif).'))
          if (typeof result.payload?.mcp?.toolsCount === 'number') {
            setAssistantToolsCount(result.payload.mcp.toolsCount)
          }
        }
      })
      .catch(error => {
        console.warn('Le service local de l’assistant est inaccessible.', error)
        if (active) setAssistantStatus('Backend MCP inaccessible.')
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!isRemote || !user) return
    let active = true
    void ensureUserProfile(user)
      .then(data => {
        if (!active) return
        const roleLabels: Record<string, string> = {
          admin: 'Administrateur',
          technician: 'Technicien',
          finance: 'Finance',
          reader: 'Lecture seule',
        }
        const updated = {
          name: data.display_name || String(user.displayName || user.email || defaultProfile.name),
          email: user.email ?? '',
          jobTitle: roleLabels[data.role ?? 'reader'] ?? 'Lecture seule',
        }
        setProfile(updated)
        setProfileDraft(updated)
      })
      .catch(error => {
        if (!active) return
        console.error('Impossible de charger le profil Firebase.', error)
        showNotice('Impossible de charger votre rôle Firebase.')
      })
    return () => { active = false }
  }, [isRemote, user])

  useEffect(() => {
    if (!isRemote || !user) return
    let active = true
    void loadUserRecord<{ seen?: string[] }>('notification_preferences', user.uid)
      .then(record => {
        if (active && Array.isArray(record?.seen)) setSeenNotifications(record.seen)
      })
      .catch(error => {
        console.error('Impossible de charger les préférences de notifications.', error)
        if (active) showNotice('Impossible de charger les notifications mémorisées.')
      })
    return () => { active = false }
  }, [isRemote, user?.uid])

  useEffect(() => {
    if (isRemote) return
    try {
      const saved = JSON.parse(localStorage.getItem('agetip-assistant-chat') ?? '[]') as unknown
      if (Array.isArray(saved) && saved.every(item => item && typeof item === 'object' && typeof item.text === 'string')) {
        if (saved.length) setChat(saved as typeof chat)
      }
    } catch (error) {
      console.error('L’historique local de l’assistant est illisible.', error)
    }
  }, [isRemote])

  useEffect(() => {
    if (!isRemote || !user) return
    let active = true
    void loadUserRecord<{ messages?: ChatMessage[] }>(
      'assistant_chat',
      user.uid,
    ).then(record => {
      if (active && Array.isArray(record?.messages) && record.messages.length) setChat(record.messages)
    }).catch(error => {
      console.error('Impossible de charger l’historique de l’assistant.', error)
      if (active) showNotice('Impossible de charger l’historique de l’assistant.')
    })
    return () => { active = false }
  }, [isRemote, user?.uid])

  useEffect(() => {
    let active = true
    if (isRemote) {
      setLiveSyncStatus('syncing')
      const unsubscribe = subscribeWorkspaceData(
        workspace => {
          if (!active) return
          setIncidents(workspace.incidents)
          setOperationalRecords(workspace.operationalRecords)
          setTonerMovements(workspace.tonerMovements)
          setDataReady(true)
          setLiveSyncStatus('live')
        },
        error => {
          console.error('Impossible de synchroniser les données depuis Firebase.', error)
          if (active) {
            setIncidents([])
            setOperationalRecords(emptyOperationalData())
            setTonerMovements([])
            setDataReady(true)
            setLiveSyncStatus('local')
            showNotice('Impossible de charger les données Firebase. Vérifiez votre rôle et les règles Firestore.')
          }
        },
      )
      return () => {
        active = false
        unsubscribe()
      }
    }

    setLiveSyncStatus('local')
    const hydrateWorkspace = async () => {
      const [backendIncidents, backendRecords, backendMovements] = await Promise.all([
        apiRequest<Incident[]>('/incidents'),
        apiRequest<Record<ModuleName, EditableRecord[]>>('/operational-records'),
        apiRequest<EditableRecord[]>('/toner-movements'),
      ])

      if (active && backendIncidents) {
        setIncidents(backendIncidents)
        localStorage.setItem('agetip-incidents', JSON.stringify(backendIncidents))
      }

      if (active && backendRecords) {
        setOperationalRecords(backendRecords)
        localStorage.setItem('agetip-operational-records', JSON.stringify(backendRecords))
      }

      if (active && backendMovements) {
        setTonerMovements(backendMovements)
        localStorage.setItem('agetip-toner-movements', JSON.stringify(backendMovements))
      }
    }

    void hydrateWorkspace()
    return () => { active = false }
  }, [isRemote, user?.uid])

  useEffect(() => {
    if (!isRemote) {
      setPersonnel(readLocalPersonnel())
      return
    }
    let active = true
    const unsubscribe = subscribePersonnel(
      members => { if (active) setPersonnel(members) },
      error => { console.warn('Synchronisation du répertoire personnel indisponible.', error) },
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [isRemote, user?.uid])

  const isAdmin = !isRemote || profile.jobTitle === 'Administrateur'
  const isAdminView = isAdmin && viewMode === 'admin'
  const canManageDocuments = !isRemote || (isAdminView || profile.jobTitle === 'Technicien' || profile.jobTitle === 'Administrateur')

  useEffect(() => {
    if (!isRemote || !isAdmin) {
      setPendingResetRequests([])
      return
    }
    let active = true
    const unsubscribe = subscribePendingPasswordResetRequests(
      requests => { if (active) setPendingResetRequests(requests) },
      error => { console.warn('Impossible de suivre les demandes de réinitialisation.', error) },
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [isRemote, isAdmin])

  useEffect(() => {
    if (!isRemote) return
    let active = true
    void loadReferenceDocuments()
      .then(docs => { if (active) setReferenceDocuments(docs) })
      .catch(error => { console.warn('Impossible de charger les documents de référence.', error) })
    return () => { active = false }
  }, [isRemote, user?.uid])

  useEffect(() => {
    const handleShortcuts = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setCommandOpen(open => !open)
        return
      }
      if (event.key !== 'Escape') return
      if (commandOpen) setCommandOpen(false)
      else if (logoutConfirm) setLogoutConfirm(false)
      else if (profileOpen) setProfileOpen(false)
      else if (invoiceImportOpen) setInvoiceImportOpen(false)
      else if (incidentImportOpen) setIncidentImportOpen(false)
      else if (notificationsOpen) setNotificationsOpen(false)
      else if (recordEditor) setRecordEditor(null)
      else if (selectedIncident) setSelectedIncident(null)
      else if (drawerOpen) setDrawerOpen(false)
    }
    window.addEventListener('keydown', handleShortcuts)
    return () => window.removeEventListener('keydown', handleShortcuts)
  }, [commandOpen, drawerOpen, incidentImportOpen, invoiceImportOpen, logoutConfirm, notificationsOpen, profileOpen, recordEditor, selectedIncident])

  const openIncidents = incidents.filter(incident => !incident.closed).length
  const sidebarBadges = useMemo<Partial<Record<Section, { count: number; tone: 'danger' | 'warning' | 'info' }>>>(() => {
    const badges: Partial<Record<Section, { count: number; tone: 'danger' | 'warning' | 'info' }>> = {}
    if (openIncidents > 0) badges.Incidents = { count: openIncidents, tone: 'danger' }
    const lowStockCount = operationalRecords['Cartouches (stock)'].filter(item => Number(item.stock) <= Number(item.minimumStock)).length
    if (lowStockCount > 0) badges['Cartouches (stock)'] = { count: lowStockCount, tone: 'warning' }
    const pendingInvoicesCount = operationalRecords['Factures SONATEL'].filter(item => item.status === 'À valider').length
    if (pendingInvoicesCount > 0) badges['Factures SONATEL'] = { count: pendingInvoicesCount, tone: 'info' }
    const todayValue = localDateValue()
    const in30Days = new Date(`${todayValue}T12:00:00`)
    in30Days.setDate(in30Days.getDate() + 30)
    const upcomingCount = operationalRecords.Maintenances.filter(item => item.date >= todayValue && item.date <= localDateValue(in30Days) && item.status !== 'Terminée').length
    if (upcomingCount > 0) badges.Maintenances = { count: upcomingCount, tone: 'warning' }
    const brokenCount = operationalRecords['Parc informatique'].filter(item => item.status === 'En panne').length
    if (brokenCount > 0) badges['Parc informatique'] = { count: brokenCount, tone: 'danger' }
    if (isAdmin && pendingResetRequests.length > 0) badges.Administration = { count: pendingResetRequests.length, tone: 'danger' }
    return badges
  }, [isAdmin, openIncidents, operationalRecords, pendingResetRequests.length])

  const navigateWithFilter = useCallback((target: string, filterText?: string) => {
    const nextSection = target as Section
    setSection(nextSection)
    setDrawerOpen(false)
    if (nextSection === 'Incidents') {
      setIncidentSearch(filterText ?? '')
      if (filterText) {
        setIncidentStatus('Tous les statuts')
        setIncidentType('Tous les types')
        setIncidentStart('')
        setIncidentEnd('')
      }
    } else if (nextSection === 'Personnel') {
      setPersonnelFilter(filterText ?? '')
    } else {
      setSearch(filterText ?? '')
    }
  }, [])

  function openIncidentForEquipment(record: EditableRecord, moduleName: 'Parc informatique' | 'Climatisation') {
    const equipmentLabel = `${record.reference} — ${record.designation}`
    setSection('Incidents')
    setSelectedIncident({
      ...emptyIncident(),
      type: moduleName === 'Climatisation' ? 'Climatisation' : 'Matériel',
      equipment: equipmentLabel,
      reporter: record.holder || '',
      description: `Anomalie signalée sur ${equipmentLabel}`,
    })
  }

  function openIncidentForPerson(personName: string) {
    setSection('Incidents')
    setSelectedIncident({
      ...emptyIncident(),
      reporter: personName,
    })
  }
  const notifications = useMemo<AppNotification[]>(() => {
    const alerts: AppNotification[] = []
    if (isAdmin && pendingResetRequests.length) {
      alerts.push({
        id: `reset-requests-${pendingResetRequests.map(item => item.id).sort().join(',')}`,
        module: 'Administration',
        title: `${pendingResetRequests.length} demande(s) de réinitialisation de mot de passe`,
        detail: pendingResetRequests.slice(0, 2).map(item => item.email).join(' · '),
        tone: 'danger',
      })
    }
    if (openIncidents) alerts.push({ id: `open-incidents-${incidents.filter(item => !item.closed).map(item => item.id).sort().join(',')}`, module: 'Incidents', title: `${openIncidents} incident(s) à traiter`, detail: 'Consulter les incidents encore ouverts.', tone: 'danger' })
    const lowStock = operationalRecords['Cartouches (stock)'].filter(item => Number(item.stock) <= Number(item.minimumStock))
    if (lowStock.length) alerts.push({ id: `low-stock-${lowStock.map(item => item.reference).sort().join(',')}`, module: 'Cartouches (stock)', title: `${lowStock.length} référence(s) de cartouches sous le seuil`, detail: lowStock.map(item => item.designation).join(', '), tone: 'warning' })
    const broken = operationalRecords['Parc informatique'].filter(item => item.status === 'En panne')
    if (broken.length) alerts.push({ id: `equipment-out-${broken.map(item => item.reference).sort().join(',')}`, module: 'Parc informatique', title: `${broken.length} équipement(s) informatique(s) en panne`, detail: broken.map(item => item.designation).join(', '), tone: 'danger' })
    const pendingInvoices = operationalRecords['Factures SONATEL'].filter(item => item.status === 'À valider')
    if (pendingInvoices.length) alerts.push({ id: `pending-invoices-${pendingInvoices.map(item => item.reference).sort().join(',')}`, module: 'Factures SONATEL', title: `${pendingInvoices.length} facture(s) SONATEL à valider`, detail: pendingInvoices.map(item => item.reference).join(', '), tone: 'info' })
    const today = localDateValue()
    const dueSoon = new Date(`${today}T12:00:00`)
    dueSoon.setDate(dueSoon.getDate() + 30)
    const upcoming = operationalRecords.Maintenances.filter(item => item.date >= today && item.date <= localDateValue(dueSoon) && item.status !== 'Terminée')
    if (upcoming.length) alerts.push({ id: `upcoming-maintenance-${upcoming.map(item => item.reference).sort().join(',')}`, module: 'Maintenances', title: `${upcoming.length} maintenance(s) prévue(s) sous 30 jours`, detail: upcoming.slice(0, 3).map(item => item.designation).join(', '), tone: 'warning' })
    return alerts
  }, [incidents, isAdmin, openIncidents, operationalRecords, pendingResetRequests])
  const unreadCount = notifications.filter(item => !seenNotifications.includes(item.id)).length
  const filteredIncidents = useMemo(() => incidents.filter(incident => {
    const query = incidentSearch.trim().toLowerCase()
    const matchesSearch = !query || [incident.id, incident.reporter, incident.type, incident.equipment, incident.description].some(value => value.toLowerCase().includes(query))
    const day = incident.reportedAt.slice(0, 10)
    const matchesStatus = incidentStatus === 'Tous les statuts' || (incidentStatus === 'Ouvert' ? !incident.closed : incident.closed)
    const matchesType = incidentType === 'Tous les types' || incident.type === incidentType
    const matchesStart = !incidentStart || day >= incidentStart
    const matchesEnd = !incidentEnd || day <= incidentEnd
    return matchesSearch && matchesStatus && matchesType && matchesStart && matchesEnd
  }), [incidents, incidentSearch, incidentStatus, incidentType, incidentStart, incidentEnd])

  const reportPeriod = periodRange(frequency, referenceDate, customStart, customEnd)
  const validReportPeriod = Boolean(reportPeriod.start && reportPeriod.end && reportPeriod.start <= reportPeriod.end)
  const reportIncidents = incidents.filter(incident => {
    const day = incident.reportedAt.slice(0, 10)
    return day >= reportPeriod.start && day <= reportPeriod.end
  })
  const reportRangeLabel = validReportPeriod ? `${dateLabel(new Date(`${reportPeriod.start}T12:00:00`))} – ${dateLabel(new Date(`${reportPeriod.end}T12:00:00`))}` : 'Période invalide'

  function showNotice(message: string) {
    setNotice(message)
    window.setTimeout(() => setNotice(''), 3500)
  }

  async function markNotificationsSeen(ids: string[]) {
    const updated = [...new Set([...seenNotifications, ...ids])]
    if (isRemote && user) {
      try {
        await saveUserRecord('notification_preferences', user.uid, { seen: updated })
      } catch (error) {
        console.error('Impossible d’enregistrer les préférences Firebase de notifications.', error)
        showNotice('Impossible de mémoriser les notifications comme lues.')
        return
      }
    }

    try {
      localStorage.setItem('agetip-seen-notifications', JSON.stringify(updated))
    } catch (error) {
      console.error('Impossible d’enregistrer les préférences de notifications.', error)
    }
    setSeenNotifications(updated)
  }

  async function migrateLocalData() {
    if (!user || localMigrationRunning) return
    setLocalMigrationRunning(true)
    try {
      const result = await importLocalWorkspaceData(user.uid)
      const workspace = await loadWorkspaceData()
      setIncidents(workspace.incidents)
      setOperationalRecords(workspace.operationalRecords)
      setTonerMovements(workspace.tonerMovements)
      showNotice(`${result.imported} enregistrement(s) transféré(s), ${result.skipped} déjà présent(s) conservé(s), ${result.personalRecordsImported} historique(s)/préférence(s) ajouté(s). Les données locales restent intactes.`)
    } catch (error) {
      console.error('Le transfert des données locales a échoué.', error)
      showNotice('Échec du transfert. Les données locales n’ont pas été supprimées ; vérifiez vos droits Firebase et réessayez.')
    } finally {
      setLocalMigrationRunning(false)
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const updated = { ...profileDraft, name: profileDraft.name.trim(), email: profileDraft.email.trim() }
    try {
      let emailVerificationSent = false
      if (isRemote && user) {
        if (updated.name !== (user.displayName ?? '')) {
          await updateProfile(user, { displayName: updated.name })
        }
        await updateUserProfileName(user.uid, updated.name)
        if (updated.email && updated.email !== (user.email ?? '')) {
          await verifyBeforeUpdateEmail(user, updated.email)
          emailVerificationSent = true
        }
      }
      localStorage.setItem('agetip-profile', JSON.stringify(updated))
      setProfile(updated)
      setProfileDraft(updated)
      setProfileOpen(false)
      showNotice(emailVerificationSent
        ? 'Nom mis à jour. Un e-mail de vérification a été envoyé pour confirmer la nouvelle adresse.'
        : isRemote ? 'Le profil a été mis à jour.' : 'Le profil a été mis à jour sur cet appareil.')
    } catch (error) {
      console.error('Impossible d’enregistrer le profil.', error)
      showNotice('Échec de la mise à jour du profil. Vérifiez les informations saisies et reconnectez-vous si besoin.')
    }
  }

  function openProfile() {
    setProfileDraft(profile)
    setLogoutConfirm(false)
    setProfileOpen(true)
  }

  function openRecordEditor(module: ModuleName, record?: EditableRecord, collection: RecordEditorState['collection'] = 'module') {
    const defaults: EditableRecord = module === 'Factures SONATEL'
      ? { reference: '', designation: '', date: localDateValue(), period: '', amount: '', category: '', status: 'À valider' }
      : module === 'Cartouches (stock)' && collection === 'movements'
        ? { reference: '', designation: '', movement: 'Sortie', reason: '', quantity: '1', date: localDateValue() }
        : module === 'Cartouches (stock)'
          ? { reference: '', designation: '', compatibility: '', stock: '0', minimumStock: '0', status: 'OK' }
          : module === 'Parc informatique'
            ? { reference: '', designation: '', holder: '', status: 'En service' }
            : module === 'Climatisation'
              ? { reference: '', designation: '', capacity: '', status: 'Opérationnel' }
              : { reference: '', designation: '', date: localDateValue(), status: 'Planifiée' }
    setRecordEditor({ module, collection, record: record ? { ...record } : defaults, originalReference: record?.reference })
  }

  async function saveImportedInvoices(candidates: InvoiceImportCandidate[]) {
    try {
      const rows = [...operationalRecords['Factures SONATEL']]
      let added = 0
      let updated = 0
      const categoryCodes: Record<string, string> = { Fixe: 'FIX', Personnel: 'PER', Passerelle: 'PAS', Africatip: 'AFR' }

      for (const candidate of candidates) {
        const periodLabel = invoicePeriodLabel(candidate.period)
        const designation = `Facture SONATEL — ${candidate.category} — ${periodLabel}`
        const duplicateIndex = rows.findIndex(row =>
          row.category === candidate.category &&
          invoicePeriodKey(row.period, row.date) === candidate.period,
        )
        const importedFields: EditableRecord = {
          reference: duplicateIndex >= 0 ? rows[duplicateIndex].reference : `SON-${candidate.period.replace('-', '')}-${categoryCodes[candidate.category]}`,
          designation,
          date: candidate.date || `${candidate.period}-01`,
          period: periodLabel,
          amount: String(Math.round(Number(candidate.amount))),
          category: candidate.category,
          status: 'À valider',
          sourceFile: candidate.sourceFile,
          sourceSheet: candidate.sourceSheet,
        }

        if (duplicateIndex >= 0) {
          if (!candidate.replaceExisting) continue
          rows[duplicateIndex] = importedFields
          updated += 1
        } else {
          rows.unshift(importedFields)
          added += 1
        }
      }

      const next = { ...operationalRecords, 'Factures SONATEL': rows }
      if (isRemote) await saveOperationalModuleToFirebase('Factures SONATEL', rows)
      localStorage.setItem('agetip-operational-records', JSON.stringify(next))
      setOperationalRecords(next)
      setInvoiceImportOpen(false)
      showNotice(`${added} facture(s) importée(s)${updated ? `, ${updated} mise(s) à jour` : ''}.`)
    } catch (error) {
      console.error('Impossible d’enregistrer les factures importées.', error)
      showNotice('Échec de l’enregistrement des factures. Vérifiez votre rôle Firebase et réessayez.')
    }
  }

  async function saveOperationalRecord(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!recordEditor) return
    const cleaned = Object.fromEntries(Object.entries(recordEditor.record).map(([key, value]) => [key, value.trim()])) as EditableRecord
    if (!cleaned.reference || !cleaned.designation) {
      showNotice('La référence et la désignation sont obligatoires.')
      return
    }
    if (recordEditor.module === 'Factures SONATEL' && (!Number.isFinite(Number(cleaned.amount)) || Number(cleaned.amount) < 0)) {
      showNotice('Saisissez un montant de facture valide, égal ou supérieur à zéro.')
      return
    }
    if (recordEditor.collection === 'movements' && (!Number.isInteger(Number(cleaned.quantity)) || Number(cleaned.quantity) < 1)) {
      showNotice('La quantité du mouvement doit être un entier supérieur à zéro.')
      return
    }

    try {
      if (recordEditor.collection === 'movements') {
        const next = [...tonerMovements]
        const index = recordEditor.originalReference ? next.findIndex(row => row.reference === recordEditor.originalReference) : -1
        if (next.some((row, rowIndex) => row.reference === cleaned.reference && rowIndex !== index)) {
          showNotice('Cette référence existe déjà. Choisissez une référence unique.')
          return
        }
        if (index < 0) next.unshift(cleaned)
        else next[index] = cleaned
        if (isRemote) await saveTonerMovementsToFirebase(next)
        localStorage.setItem('agetip-toner-movements', JSON.stringify(next))
        setTonerMovements(next)

        // Automatically adjust matching toner stock when recording a new Entrée / Sortie movement
        let stockSyncedMessage = ''
        if (!recordEditor.originalReference && (cleaned.movement === 'Entrée' || cleaned.movement === 'Sortie')) {
          const qty = Number(cleaned.quantity) || 0
          const hay = `${cleaned.designation} ${cleaned.reference}`.toLocaleLowerCase('fr-FR')
          const stockRows = [...operationalRecords['Cartouches (stock)']]
          const matchIndex = stockRows.findIndex(item =>
            hay.includes(item.reference.toLocaleLowerCase('fr-FR')) ||
            hay.includes(item.designation.toLocaleLowerCase('fr-FR')),
          )
          if (matchIndex >= 0 && qty > 0) {
            const matched = stockRows[matchIndex]
            const currentStock = Number(matched.stock) || 0
            const updatedStock = cleaned.movement === 'Entrée' ? currentStock + qty : Math.max(0, currentStock - qty)
            const minStock = Number(matched.minimumStock) || 0
            const updatedStatus = updatedStock === 0 ? 'Rupture' : updatedStock <= minStock ? 'À commander' : 'OK'
            stockRows[matchIndex] = { ...matched, stock: String(updatedStock), status: updatedStatus }
            const nextOperational = { ...operationalRecords, 'Cartouches (stock)': stockRows }
            if (isRemote) await saveOperationalModuleToFirebase('Cartouches (stock)', stockRows)
            localStorage.setItem('agetip-operational-records', JSON.stringify(nextOperational))
            setOperationalRecords(nextOperational)
            stockSyncedMessage = ` Stock ${matched.reference} ajusté à ${updatedStock}.`
          }
        }
        setRecordEditor(null)
        showNotice((recordEditor.originalReference ? 'Les modifications ont été enregistrées.' : 'Le mouvement a été enregistré.') + stockSyncedMessage)
        return
      } else {
        const next = { ...operationalRecords }
        const rows = [...next[recordEditor.module]]
        const index = recordEditor.originalReference ? rows.findIndex(row => row.reference === recordEditor.originalReference) : -1
        if (rows.some((row, rowIndex) => row.reference === cleaned.reference && rowIndex !== index)) {
          showNotice('Cette référence existe déjà. Choisissez une référence unique.')
          return
        }
        if (index < 0) rows.unshift(cleaned)
        else rows[index] = cleaned
        next[recordEditor.module] = rows
        if (isRemote) await saveOperationalModuleToFirebase(recordEditor.module, rows)
        localStorage.setItem('agetip-operational-records', JSON.stringify(next))
        setOperationalRecords(next)
      }
      setRecordEditor(null)
      showNotice(recordEditor.originalReference ? 'Les modifications ont été enregistrées.' : 'Le nouvel enregistrement a été ajouté.')
    } catch (error) {
      console.error('Impossible d’enregistrer les modifications.', error)
      showNotice('Échec de l’enregistrement. Vérifiez votre rôle Firebase et réessayez.')
    }
  }

  async function saveImportedIncidents(candidates: IncidentImportCandidate[]) {
    try {
      const next = [...incidents]
      let added = 0
      let updated = 0

      for (const candidate of candidates) {
        const index = next.findIndex(item => item.id.trim().toLocaleLowerCase('fr-FR') === candidate.incident.id.trim().toLocaleLowerCase('fr-FR'))
        if (index >= 0) {
          if (!candidate.replaceExisting) continue
          next[index] = candidate.incident
          updated += 1
        } else {
          next.unshift(candidate.incident)
          added += 1
        }
      }

      if (isRemote) await saveIncidentsToFirebase(next)
      localStorage.setItem('agetip-incidents', JSON.stringify(next))
      setIncidents(next)
      setIncidentImportOpen(false)
      showNotice(`${added} incident(s) importé(s)${updated ? `, ${updated} mis à jour` : ''}.`)
    } catch (error) {
      console.error('Impossible d’enregistrer les incidents importés.', error)
      showNotice('Échec de l’import des incidents. Vérifiez votre rôle Firebase et réessayez.')
    }
  }

  async function saveIncident(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedIncident) return
    const exists = incidents.some(incident => incident.id === selectedIncident.id)
    const updated = exists
      ? incidents.map(incident => incident.id === selectedIncident.id ? selectedIncident : incident)
      : [selectedIncident, ...incidents]
    try {
      if (isRemote) await saveIncidentsToFirebase(updated)
      localStorage.setItem('agetip-incidents', JSON.stringify(updated))
      setIncidents(updated)
    } catch (error) {
      console.error('Impossible d’enregistrer l’incident.', error)
      showNotice('Échec de l’enregistrement de l’incident. Vérifiez votre rôle Firebase et réessayez.')
      return
    }
    setSelectedIncident(null)
    showNotice(exists ? 'La fiche d’incident a été mise à jour.' : 'La fiche d’incident a été enregistrée.')
  }

  async function deleteIncident() {
    if (!selectedIncident) return
    const updated = incidents.filter(item => item.id !== selectedIncident.id)
    try {
      if (isRemote) await saveIncidentsToFirebase(updated)
      localStorage.setItem('agetip-incidents', JSON.stringify(updated))
      setIncidents(updated)
      setSelectedIncident(null)
      showNotice('La fiche d’incident a été supprimée.')
    } catch (error) {
      console.error('Impossible de supprimer l’incident.', error)
      showNotice('Échec de la suppression. Vérifiez votre rôle Firebase et réessayez.')
    }
  }

  async function downloadReport() {
    try {
      const data = getReportData(reportType, reportIncidents)
      const report = {
        title: reportType,
        period: reportRangeLabel,
        generatedAt: new Date().toLocaleString('fr-FR'),
        incidents: reportIncidents,
        modules: chosenModules,
        sections: includedSections,
        data,
        analysis: analyzeReport(reportType, reportIncidents, data),
        dataSource: isRemote
          ? 'Données synchronisées depuis Firebase.'
          : 'Données de démonstration — à remplacer par les données Firebase avant tout usage opérationnel.',
      }
      const { exportReport } = await import('./reportExports')
      await exportReport(reportFormat, report, document.getElementById('report-preview'))
      showNotice(`Rapport exporté au format ${reportFormat}.`)
    } catch (error) {
      console.error('Échec de l’export du rapport', error)
      showNotice('L’export a échoué. Veuillez réessayer.')
    }
  }

  function getReportData(type: ReportType, matchingIncidents: Incident[]) {
    const incidentRows = matchingIncidents.map(incident => ({
      Module: 'Incidents',
      Référence: incident.id,
      Date: incident.reportedAt.replace('T', ' '),
      'Signalé par': incident.reporter,
      Classification: incident.classification,
      Catégorie: incident.type,
      Équipement: incident.equipment || 'Non renseigné',
      Désignation: incident.description,
      Cause: incident.cause || 'Non renseignée',
      'Responsable de prise en charge': incident.assignee || 'Non assigné',
      Traitements: incident.treatments || 'En attente',
      'Prise en charge': incident.takenAt.replace('T', ' ') || 'En attente',
      Statut: incident.closed ? 'Clôturé' : 'Ouvert',
      'Date de clôture': incident.closedAt.replace('T', ' ') || '—',
    }))
    if (type === 'Incidents') return incidentRows
    if (type === 'Rapport général' || type === 'Rapport consolidé') {
      const rows: Record<string, string>[] = []
      if (chosenModules.includes('Incidents')) rows.push(...incidentRows)
      if (chosenModules.includes('Factures SONATEL')) rows.push(...operationalRecords['Factures SONATEL'].filter(item => item.date >= reportPeriod.start && item.date <= reportPeriod.end).map(item => ({ Module: 'Factures SONATEL', Référence: item.reference, Date: item.date, Période: item.period, Catégorie: item.category, Désignation: item.designation, 'Montant (FCFA)': item.amount, Statut: item.status })))
      if (chosenModules.includes('Cartouches (stock)')) {
        rows.push(...operationalRecords['Cartouches (stock)'].map(item => ({ Module: 'Stock de cartouches', Référence: item.reference, Désignation: item.designation, 'Imprimante compatible': item.compatibility, Stock: item.stock, 'Seuil minimum': item.minimumStock, État: item.status, 'État observé le': localDateValue() })))
        rows.push(...tonerMovements.filter(item => item.date >= reportPeriod.start && item.date <= reportPeriod.end).map(item => ({ Module: 'Cartouches (stock)', Nature: 'Mouvement', Référence: item.reference, Date: item.date, Mouvement: item.movement, Motif: item.reason, Désignation: item.designation, Quantité: item.quantity })))
      }
      if (chosenModules.includes('Parc informatique')) rows.push(...operationalRecords['Parc informatique'].map(item => ({ Module: 'Parc informatique', Référence: item.reference, Désignation: item.designation, Affectation: item.holder, État: item.status, 'État observé le': localDateValue() })))
      if (chosenModules.includes('Climatisation')) rows.push(...operationalRecords.Climatisation.map(item => {
        const linkedMaintenance = operationalRecords.Maintenances.filter(maintenance => maintenance.designation.includes(item.reference))
        const completed = linkedMaintenance.filter(maintenance => maintenance.status === 'Terminée' && maintenance.date <= localDateValue()).sort((a, b) => b.date.localeCompare(a.date))[0]
        const upcoming = linkedMaintenance.filter(maintenance => maintenance.status !== 'Terminée' && maintenance.date >= localDateValue()).sort((a, b) => a.date.localeCompare(b.date))[0]
        return { Module: 'Climatisation', Référence: item.reference, Désignation: item.designation, Capacité: item.capacity, 'Dernière maintenance terminée': completed?.date ?? 'Non renseignée', 'Prochaine maintenance': upcoming?.date ?? 'À planifier', État: item.status, 'État observé le': localDateValue() }
      }))
      if (chosenModules.includes('Maintenances')) rows.push(...operationalRecords.Maintenances.filter(item => item.date >= reportPeriod.start && item.date <= reportPeriod.end).map(item => ({ Module: 'Maintenances', Référence: item.reference, Date: item.date, Désignation: item.designation, Statut: item.status })))
      return rows
    }

    if (type === 'Factures SONATEL') return operationalRecords['Factures SONATEL'].filter(item => item.date >= reportPeriod.start && item.date <= reportPeriod.end).map(item => ({ 'N° facture SONATEL': item.reference, Date: item.date, 'Période facturée': item.period, Catégorie: item.category, Désignation: item.designation, 'Montant (FCFA)': item.amount, Statut: item.status }))
    if (type === 'Cartouches (stock)') return [
      ...operationalRecords['Cartouches (stock)'].map(item => ({ Module: 'Stock de cartouches', Référence: item.reference, Désignation: item.designation, Compatibilité: item.compatibility, Stock: item.stock, 'Seuil minimum': item.minimumStock, État: item.status, 'État observé le': localDateValue() })),
      ...tonerMovements.filter(item => item.date >= reportPeriod.start && item.date <= reportPeriod.end).map(item => ({ Module: 'Cartouches (stock)', Nature: 'Mouvement', Référence: item.reference, Date: item.date, Mouvement: item.movement, Motif: item.reason, Désignation: item.designation, Quantité: item.quantity })),
    ]
    if (type === 'Parc informatique') return operationalRecords['Parc informatique'].map(item => ({ Référence: item.reference, Désignation: item.designation, Affectation: item.holder, État: item.status, 'État observé le': localDateValue() }))
    if (type === 'Climatiseurs') return operationalRecords.Climatisation.map(item => {
      const linkedMaintenance = operationalRecords.Maintenances.filter(maintenance => maintenance.designation.includes(item.reference))
      const completed = linkedMaintenance.filter(maintenance => maintenance.status === 'Terminée' && maintenance.date <= localDateValue()).sort((a, b) => b.date.localeCompare(a.date))[0]
      const upcoming = linkedMaintenance.filter(maintenance => maintenance.status !== 'Terminée' && maintenance.date >= localDateValue()).sort((a, b) => a.date.localeCompare(b.date))[0]
      return { Référence: item.reference, Désignation: item.designation, Capacité: item.capacity, 'Dernière maintenance terminée': completed?.date ?? 'Non renseignée', 'Prochaine maintenance': upcoming?.date ?? 'À planifier', État: item.status, 'État observé le': localDateValue() }
    })
    return operationalRecords.Maintenances.filter(item => item.date >= reportPeriod.start && item.date <= reportPeriod.end).map(item => ({ Référence: item.reference, Intervention: item.designation, Date: item.date, Statut: item.status }))
  }

  const reportData = getReportData(reportType, reportIncidents)
  const reportAnalysis = analyzeReport(reportType, reportIncidents, reportData)

  function renderIncidentTable() {
    return <div className="table-wrap"><table><thead><tr><th>N° d’identification</th><th>Date et heure de signalisation</th><th>Personne qui a signalé</th><th>Niveau de classification</th><th>Type</th><th>Descriptif</th><th>Statut</th></tr></thead>
      <tbody>{filteredIncidents.map(incident => <tr key={incident.id} onClick={() => setSelectedIncident(incident)} className="clickable">
        <td className="strong">{incident.id}</td><td>{new Date(incident.reportedAt).toLocaleString('fr-FR')}</td><td>{incident.reporter}</td>
        <td><span className={`badge ${incident.classification.toLowerCase()}`}>{incident.classification}</span></td><td>{incident.type}</td>
        <td>{incident.description}</td><td><span className={`badge ${incident.closed ? 'closed' : 'open'}`}>{incident.closed ? 'Clôturé' : 'Ouvert'}</span></td>
      </tr>)}</tbody></table>{filteredIncidents.length === 0 && <div className="empty-state">Aucun incident ne correspond à votre recherche.</div>}</div>
  }

  function renderModuleTable() {
    if (section === 'Incidents') return renderIncidentTable()
    const moduleName = section as ModuleName
    const isInvoices = section === 'Factures SONATEL'
    const isStock = section === 'Cartouches (stock)'
    const isMovements = isStock && stockTab === 'Mouvements de cartouches'
    const records = isMovements ? tonerMovements : operationalRecords[moduleName]
    const keys = isInvoices ? ['reference', 'designation', 'period', 'category', 'date', 'amount', 'status']
      : isMovements ? ['reference', 'movement', 'reason', 'quantity', 'date']
      : isStock ? ['reference', 'designation', 'compatibility', 'stock', 'minimumStock', 'status']
      : section === 'Parc informatique' ? ['reference', 'designation', 'holder', 'status']
      : section === 'Climatisation' ? ['reference', 'designation', 'capacity', 'status']
      : ['reference', 'designation', 'date', 'status']
    const isAssetModule = section === 'Parc informatique' || section === 'Climatisation'
    const matching = records.filter(record => Object.values(record).some(value => String(value).toLowerCase().includes(search.toLowerCase())))
    return <div className="table-wrap"><table><thead><tr>{keys.map(key => <th key={key}>{isInvoices && key === 'reference' ? 'N° facture SONATEL' : recordLabels[key] ?? key}</th>)}{isAssetModule && <th>Liens</th>}<th>Actions</th></tr></thead>
      <tbody>{matching.map(record => {
        const linkedIncidents = isAssetModule
          ? incidents.filter(incident => incident.equipment.toLocaleLowerCase('fr-FR').includes(record.reference.toLocaleLowerCase('fr-FR')))
          : []
        const openLinked = linkedIncidents.filter(incident => !incident.closed).length
        return <tr key={record.reference}>
          {keys.map((key, column) => <td key={key} className={column === 0 ? 'strong' : ''}>{key === 'status' ? <span className={`badge ${record[key].toLowerCase().replaceAll(' ', '-')}`}>{record[key]}</span> : key === 'amount' ? `${Number(record[key] || 0).toLocaleString('fr-FR')} FCFA` : key === 'date' ? new Date(`${record[key]}T12:00:00`).toLocaleDateString('fr-FR') : record[key]}</td>)}
          {isAssetModule && <td>
            {linkedIncidents.length > 0 ? (
              <button
                type="button"
                className={`table-link-pill ${openLinked > 0 ? 'is-alert' : ''}`}
                onClick={() => navigateWithFilter('Incidents', record.reference)}
                title="Voir les incidents associés à cet équipement"
              >
                <AlertTriangle size={12} />
                {openLinked > 0 ? `${openLinked} ouvert(s)` : `${linkedIncidents.length} historique`}
              </button>
            ) : (
              <span className="table-link-muted">Aucun incident</span>
            )}
          </td>}
          <td className="table-action-cell">
            <button className="button light small-button" onClick={() => openRecordEditor(moduleName, record, isMovements ? 'movements' : 'module')}><Pencil size={13}/>Modifier</button>
            {isAssetModule && (
              <button
                className="button light small-button"
                onClick={() => openIncidentForEquipment(record, section as 'Parc informatique' | 'Climatisation')}
                title={`Déclarer un incident pour ${record.reference}`}
              >
                <AlertTriangle size={13}/>Incident
              </button>
            )}
          </td>
        </tr>
      })}</tbody></table>{matching.length === 0 && <div className="empty-state">Aucun résultat.</div>}</div>
  }

  async function uploadTrainingFiles(selected: File[]) {
    if (!selected.length || uploadingDocs) return
    if (!canManageDocuments) {
      showNotice('Seuls les administrateurs et techniciens peuvent ajouter des documents pour l’IA.')
      return
    }
    setUploadingDocs(true)
    let added = 0
    let indexed = 0
    try {
      for (const file of selected) {
        let extractedText: string | undefined
        try {
          extractedText = await extractReferenceText(file)
        } catch (error) {
          console.warn(`Le document ${file.name} sera stocké sans index texte.`, error)
        }

        if (isRemote && user) {
          const docRecord = await uploadReferenceDocument(file, user.uid, extractedText)
          setReferenceDocuments(current => [docRecord, ...current])
        } else {
          if (!extractedText) {
            throw new Error(`Aucun texte exploitable dans ${file.name} pour l’indexation locale.`)
          }
          const localDoc: ReferenceDocument = {
            name: file.name,
            size: file.size,
            type: file.type || 'text/plain',
            path: `local/${crypto.randomUUID()}-${file.name}`,
            inlineText: extractedText.slice(0, 100_000),
            storageMode: 'local',
            uploadedAt: new Date().toISOString(),
          }
          setReferenceDocuments(current => {
            const next = [localDoc, ...current]
            try { localStorage.setItem('agetip-reference-documents', JSON.stringify(next)) } catch {}
            return next
          })
        }
        added += 1
        if (extractedText) indexed += 1
      }
      showNotice(`${added} document(s) ajouté(s), ${indexed} indexé(s) pour entraîner l’assistant IA.`)
    } catch (error) {
      console.error('Impossible de charger un document pour l’IA.', error)
      showNotice(error instanceof Error ? error.message : 'Échec de l’ajout des documents.')
    } finally {
      setUploadingDocs(false)
    }
  }

  async function removeTrainingDocument(file: ReferenceDocument) {
    try {
      if (isRemote && file.storageMode !== 'local') {
        await deleteReferenceDocument(file)
      }
      setReferenceDocuments(current => {
        const next = current.filter(document => document.path !== file.path)
        if (!isRemote) {
          try { localStorage.setItem('agetip-reference-documents', JSON.stringify(next)) } catch {}
        }
        return next
      })
      showNotice('Document supprimé de la base IA.')
    } catch (error) {
      console.error('Impossible de supprimer le document.', error)
      showNotice('Échec de la suppression. Vérifiez vos droits et réessayez.')
    }
  }

  async function applyAssistantProposal(proposal: AssistantActionProposal) {
    try {
      if (proposal.kind === 'create_incident') {
        const exists = incidents.some(item => item.id === proposal.incident.id)
        const updated = exists
          ? incidents.map(item => item.id === proposal.incident.id ? proposal.incident : item)
          : [proposal.incident, ...incidents]
        if (isRemote) await saveIncidentsToFirebase(updated)
        localStorage.setItem('agetip-incidents', JSON.stringify(updated))
        setIncidents(updated)
        setProposalStates(prev => ({ ...prev, [proposal.id]: 'applied' }))
        showNotice(`Fiche d’incident ${proposal.incident.id} enregistrée.`)
        return
      }

      if (proposal.kind === 'create_maintenance') {
        const rows = [proposal.record, ...operationalRecords.Maintenances.filter(r => r.reference !== proposal.record.reference)]
        const next = { ...operationalRecords, Maintenances: rows }
        if (isRemote) await saveOperationalModuleToFirebase('Maintenances', rows)
        localStorage.setItem('agetip-operational-records', JSON.stringify(next))
        setOperationalRecords(next)
        setProposalStates(prev => ({ ...prev, [proposal.id]: 'applied' }))
        showNotice(`Maintenance ${proposal.record.reference} planifiée.`)
        return
      }

      if (proposal.kind === 'create_toner_movement') {
        const nextMovements = [proposal.record, ...tonerMovements.filter(r => r.reference !== proposal.record.reference)]
        if (isRemote) await saveTonerMovementsToFirebase(nextMovements)
        localStorage.setItem('agetip-toner-movements', JSON.stringify(nextMovements))
        setTonerMovements(nextMovements)

        let stockSyncedMessage = ''
        const movementKind = proposal.record.movement
        if (movementKind === 'Entrée' || movementKind === 'Sortie') {
          const qty = Number(proposal.record.quantity) || 0
          const hay = `${proposal.record.designation} ${proposal.record.reference}`.toLocaleLowerCase('fr-FR')
          const stockRows = [...operationalRecords['Cartouches (stock)']]
          const matchIndex = stockRows.findIndex(item =>
            hay.includes(item.reference.toLocaleLowerCase('fr-FR')) ||
            hay.includes(item.designation.toLocaleLowerCase('fr-FR')),
          )
          if (matchIndex >= 0 && qty > 0) {
            const matched = stockRows[matchIndex]
            const currentStock = Number(matched.stock) || 0
            const updatedStock = movementKind === 'Entrée' ? currentStock + qty : Math.max(0, currentStock - qty)
            const minStock = Number(matched.minimumStock) || 0
            const updatedStatus = updatedStock === 0 ? 'Rupture' : updatedStock <= minStock ? 'À commander' : 'OK'
            stockRows[matchIndex] = { ...matched, stock: String(updatedStock), status: updatedStatus }
            const nextOperational = { ...operationalRecords, 'Cartouches (stock)': stockRows }
            if (isRemote) await saveOperationalModuleToFirebase('Cartouches (stock)', stockRows)
            localStorage.setItem('agetip-operational-records', JSON.stringify(nextOperational))
            setOperationalRecords(nextOperational)
            stockSyncedMessage = ` Stock ${matched.reference} mis à jour à ${updatedStock}.`
          }
        }

        setProposalStates(prev => ({ ...prev, [proposal.id]: 'applied' }))
        showNotice(`Mouvement ${proposal.record.reference} enregistré.${stockSyncedMessage}`)
      }
    } catch (error) {
      console.error('Échec de validation de la proposition IA.', error)
      showNotice('Impossible d’enregistrer cette action. Vérifiez vos permissions Firebase.')
    }
  }

  function editAssistantProposal(proposal: AssistantActionProposal) {
    if (proposal.kind === 'create_incident') {
      setSection('Incidents')
      setSelectedIncident(proposal.incident)
    } else if (proposal.kind === 'create_maintenance') {
      setSection('Maintenances')
      setRecordEditor({ module: 'Maintenances', collection: 'module', record: proposal.record })
    } else if (proposal.kind === 'create_toner_movement') {
      setSection('Cartouches (stock)')
      setStockTab('Mouvements de cartouches')
      setRecordEditor({ module: 'Cartouches (stock)', collection: 'movements', record: proposal.record })
    }
  }

  async function sendChat(event?: FormEvent<HTMLFormElement>, presetQuestion?: string) {
    event?.preventDefault()
    const question = (presetQuestion ?? chatInput).trim()
    if (!question || assistantLoading) return
    const userMessage: ChatMessage = { role: 'user', text: question }
    const pendingMessages = [...chat, userMessage]
    setChat(pendingMessages)
    if (!presetQuestion) setChatInput('')
    setAssistantLoading(true)
    try {
      let docs = referenceDocuments
      if (isRemote) {
        try {
          docs = await loadReferenceDocuments()
          setReferenceDocuments(docs)
        } catch (error) {
          console.warn('Utilisation de la liste locale des documents en cache.', error)
        }
      }

      // Keep legacy document retrieval only for Storage-only docs without inlineText
      const docsMissingInline = docs.filter(doc => !doc.inlineText && Boolean(doc.textPath))
      const retrieval = docsMissingInline.length
        ? await findDocumentContext(docsMissingInline, question)
        : { context: '', sources: [] as string[] }

      const routed = retrieval.context
        ? buildRoutedAssistantContext({
            question,
            incidents: [],
            operationalRecords: emptyOperationalData(),
            tonerMovements: [],
            personnel: [],
            documents: [],
            documentContext: retrieval.context,
            documentSources: retrieval.sources,
          })
        : { context: '', sources: [] as string[] }

      const idToken = isRemote && user ? await user.getIdToken() : undefined
      const reply = await askLocalAssistant(
        pendingMessages.slice(-12).map(message => ({ role: message.role, content: message.text })),
        routed.context,
        idToken,
        assistantWebSearch,
        {
          incidents,
          operationalRecords,
          tonerMovements,
          personnel,
          documents: docs,
        },
      )

      const mergedSources = [...new Set([...reply.sources, ...routed.sources])]
      const assistantMessage: ChatMessage = {
        role: 'assistant',
        text: reply.answer,
        sources: mergedSources.length ? mergedSources : ['Serveur MCP AGETIP'],
        ...(reply.webSources.length ? { webSources: reply.webSources } : {}),
        ...(reply.toolTraces.length ? { toolTraces: reply.toolTraces } : {}),
        ...(reply.proposals.length ? { proposals: reply.proposals } : {}),
        ...(reply.meta ? { meta: reply.meta } : {}),
      }
      const completedMessages = [...pendingMessages, assistantMessage]
      setChat(completedMessages)
      try {
        const persistedMessages = completedMessages.slice(-40).map(item => ({
          role: item.role,
          text: item.text,
          ...(item.sources?.length ? { sources: item.sources } : {}),
          ...(item.webSources?.length ? { webSources: item.webSources } : {}),
          ...(item.toolTraces?.length ? { toolTraces: item.toolTraces } : {}),
        }))
        if (isRemote && user) {
          await saveUserRecord('assistant_chat', user.uid, { messages: persistedMessages })
        } else {
          localStorage.setItem('agetip-assistant-chat', JSON.stringify(persistedMessages))
        }
      } catch (error) {
        console.error('La réponse est disponible, mais son historique n’a pas pu être enregistré.', error)
        showNotice('Réponse reçue, mais historique non enregistré.')
      }
    } catch (error) {
      console.error('La réponse de l’assistant local a échoué.', error)
      showNotice(error instanceof Error ? error.message : 'Impossible de joindre le serveur MCP/IA. Vérifiez le backend et Ollama.')
      setChat(current => current.filter((message, index) => !(index === current.length - 1 && message === userMessage)))
    } finally {
      setAssistantLoading(false)
    }
  }

  const now = new Date()
  const greetingDate = dateLabel(now)
  const isReport = section === 'Rapports'
  const sectionTitle = section === 'Tableau de bord' ? `Bonjour ${profile.name.split(' ')[0]}` : section

  if (isRemote && !dataReady) {
    return <main className="auth-page"><section className="auth-card"><strong>AGETIP</strong><p>Chargement sécurisé des données depuis Firebase…</p></section></main>
  }

  return <div className="app-shell">
    <aside className={`sidebar ${drawerOpen ? 'sidebar-open' : ''}`}>
      <div className="brand"><div className="brand-mark"><img src="/assets/logo-agetip.png" alt="Logo AGETIP"/></div><div><strong>AGETIP</strong><small>Informatique & technique</small></div><button className="mobile-close icon-button" onClick={() => setDrawerOpen(false)} aria-label="Fermer le menu"><X size={18}/></button></div>
      {isAdmin && (
        <div className="space-switcher" role="group" aria-label="Choisir l’espace">
          <button
            type="button"
            className={isAdminView ? 'is-active' : ''}
            onClick={() => setViewMode('admin')}
          >
            <ShieldCheck size={13}/>
            <span>Admin</span>
            {pendingResetRequests.length > 0 && <b className="space-dot">{pendingResetRequests.length}</b>}
          </button>
          <button
            type="button"
            className={!isAdminView ? 'is-active' : ''}
            onClick={() => {
              setViewMode('user')
              if (section === 'Administration') setSection('Tableau de bord')
            }}
          >
            <UserRound size={13}/>
            <span>Utilisateur</span>
          </button>
        </div>
      )}
      <nav>{navGroups.map(group => <div className="nav-group" key={group.label || 'home'}>{group.label && <div className="nav-label">{group.label}</div>}
        {group.items.map(item => {
          const badge = sidebarBadges[item.name]
          return <button key={item.name} className={`nav-item ${item.name === 'Assistant IA' ? 'assistant-nav' : ''} ${section === item.name ? 'active' : ''}`} onClick={() => { setSection(item.name); setDrawerOpen(false) }}>
            <item.icon size={16}/>
            <span>{item.name}</span>
            {item.name === 'Assistant IA' && <small>MCP · IA</small>}
            {badge && <span className={`nav-badge ${badge.tone}`}>{badge.count > 99 ? '99+' : badge.count}</span>}
          </button>
        })}
      </div>)}
        {isAdminView && (
          <div className="nav-group">
            <div className="nav-label">Administration</div>
            <button
              className={`nav-item admin-nav-item ${section === 'Administration' ? 'active' : ''}`}
              onClick={() => { setSection('Administration'); setDrawerOpen(false) }}
            >
              <KeyRound size={16}/>
              <span>Espace Admin</span>
              {pendingResetRequests.length > 0 && (
                <span className="nav-badge danger">{pendingResetRequests.length}</span>
              )}
            </button>
          </div>
        )}
      </nav>
      <div className="sidebar-bottom">
        <button className={`nav-item ${section === 'Paramètres' ? 'active' : ''}`} onClick={() => setSection('Paramètres')}><Settings size={16}/><span>Paramètres</span></button>
        <button className="nav-item" onClick={openProfile}><UserRound size={16}/><span>Mon profil</span></button>
        <button className="nav-item" onClick={() => { openProfile(); setLogoutConfirm(true) }}><LogOut size={16}/><span>Déconnexion</span></button>
        <button className="user-profile" onClick={openProfile}><div className="avatar">{initials(profile.name)}</div><div><strong>{profile.name}</strong><small>{profile.jobTitle}</small></div><ChevronDown size={15}/></button>
      </div>
    </aside>
    {drawerOpen && <button className="sidebar-scrim" onClick={() => setDrawerOpen(false)} aria-label="Fermer le menu"/>}
    <main className="main-area">
      <header className="topbar">
        <button className="mobile-menu icon-button" onClick={() => setDrawerOpen(true)} aria-label="Ouvrir le menu"><Menu size={20}/></button>
        <div className="breadcrumb">AGETIP <ChevronRight size={14}/><span>{section}</span></div>
        <button type="button" className="topbar-search-trigger" onClick={() => setCommandOpen(true)} aria-label="Recherche globale (Ctrl+K)">
          <Search size={14}/>
          <span>Rechercher un incident, équipement, collègue…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="top-actions">
          <span className={`live-sync-pill ${liveSyncStatus}`} title={liveSyncStatus === 'live' ? 'Synchronisation temps réel Firebase active' : 'Mode local'}>
            <i/>
            <span>{liveSyncStatus === 'live' ? 'En direct' : liveSyncStatus === 'syncing' ? 'Connexion…' : 'Local'}</span>
          </span>
          <div className="notification-wrap">
            <button className={`icon-button notification ${notificationsOpen ? 'is-open' : ''}`} onClick={() => setNotificationsOpen(!notificationsOpen)} aria-label={`Notifications : ${unreadCount} non lue(s)`} aria-expanded={notificationsOpen}>
              <Bell size={18}/>{unreadCount > 0 && <span className="notification-count">{unreadCount > 9 ? '9+' : unreadCount}</span>}
            </button>
            {notificationsOpen && <>
              <button className="popover-scrim" onClick={() => setNotificationsOpen(false)} aria-label="Fermer les notifications"/>
              <section className="notification-panel" aria-label="Notifications">
                <div className="notification-heading"><div><h2>Notifications</h2><span>{unreadCount ? `${unreadCount} nouvelle(s)` : 'Tout est à jour'}</span></div>{unreadCount > 0 && <button className="text-link" onClick={() => { void markNotificationsSeen(notifications.map(item => item.id)) }}><CheckCheck size={14}/>Tout lire</button>}</div>
                <div className="notification-list">{notifications.length ? notifications.map(item => {
                  const isUnread = !seenNotifications.includes(item.id)
                  return <button className={`notification-item ${isUnread ? 'unread' : ''}`} key={item.id} onClick={() => { void markNotificationsSeen([item.id]); if (item.module === 'Administration') setViewMode('admin'); setSection(item.module); setNotificationsOpen(false) }}>
                    <span className={`notification-symbol ${item.tone}`}><Bell size={14}/></span><span className="notification-copy"><strong>{item.title}</strong><small>{item.detail}</small></span>{isUnread && <span className="unread-indicator" aria-label="Non lue"/>}
                  </button>
                }) : <div className="notification-empty"><Check size={18}/><strong>Aucune alerte opérationnelle</strong><span>Les alertes apparaîtront ici.</span></div>}</div>
                <div className="notification-footer">Les alertes sont calculées en temps réel à partir des données{isRemote ? ' Firebase.' : ' locales.'}</div>
              </section>
            </>}
          </div>
          <button className="profile-trigger" onClick={openProfile} aria-label={`Ouvrir le profil de ${profile.name}`}><span className="top-avatar">{initials(profile.name)}</span><span className="profile-trigger-name">{profile.name}</span><ChevronDown size={14}/></button>
        </div>
      </header>
      <div className="page-content">
        <div className="page-heading"><div><h1>{section === 'Administration' ? 'Espace Administratrice' : sectionTitle}</h1>{section === 'Tableau de bord' ? <p>Situation en direct au {greetingDate} · {personnel.length} collaborateur(s) · {openIncidents} incident(s) ouvert(s){isAdmin ? ` · ${isAdminView ? 'Vue Administratrice' : 'Vue Utilisateur'}` : ''}.</p> : section === 'Incidents' ? <p>Enregistrez, importez et suivez les fiches officielles d’incidents informatiques et techniques.</p> : section === 'Personnel' ? <p>Répertoire connecté aux équipements affectés et aux incidents AGETIP.</p> : section === 'Administration' ? <p>Validez les demandes de réinitialisation de mot de passe, gérez les rôles Firebase et la base d’entraînement IA.</p> : null}</div>
          {section === 'Tableau de bord' && <button className="button primary" onClick={() => { setSection('Incidents'); setSelectedIncident(emptyIncident()) }}><Plus size={16}/>Nouvel incident</button>}
          {section === 'Incidents' && <div className="page-heading-actions">
            <button className="button light" onClick={() => setIncidentImportOpen(true)}><Upload size={15}/>Importer</button>
            <button className="button primary" onClick={() => setSelectedIncident(emptyIncident())}><Plus size={16}/>Nouvel incident</button>
          </div>}
        </div>
        {section === 'Tableau de bord' && <Dashboard
          incidents={incidents}
          records={operationalRecords}
          personnelCount={personnel.length}
          assistantStatus={assistantStatus}
          isLive={liveSyncStatus === 'live'}
          setSection={setSection}
          openIncident={setSelectedIncident}
          onNewIncident={() => { setSection('Incidents'); setSelectedIncident(emptyIncident()) }}
          onImportInvoices={() => { setSection('Factures SONATEL'); setInvoiceImportOpen(true) }}
          onNewMaintenance={() => { setSection('Maintenances'); openRecordEditor('Maintenances') }}
          onNewTonerMovement={() => { setSection('Cartouches (stock)'); setStockTab('Mouvements de cartouches'); openRecordEditor('Cartouches (stock)', undefined, 'movements') }}
          onOpenRecord={(moduleName, record) => { setSection(moduleName); openRecordEditor(moduleName, record) }}
          onFilterIncidentsMonth={(monthKey) => {
            setSection('Incidents')
            setIncidentStatus('Tous les statuts')
            setIncidentType('Tous les types')
            setIncidentSearch('')
            setIncidentStart(`${monthKey}-01`)
            const [y, m] = monthKey.split('-').map(Number)
            const lastDay = new Date(y, m, 0).getDate()
            setIncidentEnd(`${monthKey}-${String(lastDay).padStart(2, '0')}`)
          }}
        />}
        {section === 'Personnel' && <PersonnelDirectory
          isRemote={isRemote}
          canManage={isAdminView}
          initialQuery={personnelFilter}
          incidents={incidents}
          devices={operationalRecords['Parc informatique']}
          onMembersChange={setPersonnel}
          onViewIncidents={personName => navigateWithFilter('Incidents', personName)}
          onViewDevices={personName => navigateWithFilter('Parc informatique', personName)}
          onReportIncidentFor={openIncidentForPerson}
        />}
        {section === 'Incidents' && <section className="panel module-panel">
          <div className="filter-row"><label className="search-box"><Search size={16}/><input value={incidentSearch} onChange={event => setIncidentSearch(event.target.value)} placeholder="Rechercher..." /></label>
            <label className="select-box"><Filter size={14}/><select value={incidentStatus} onChange={event => setIncidentStatus(event.target.value)}><option>Tous les statuts</option><option>Ouvert</option><option>Clôturé</option></select></label>
            <label className="select-box"><select value={incidentType} onChange={event => setIncidentType(event.target.value)}><option>Tous les types</option>{incidentTypes.map(type => <option key={type}>{type}</option>)}</select></label>
            <label className="date-filter"><CalendarDays size={14}/><input type="date" aria-label="Filtrer depuis la date" value={incidentStart} onChange={event => setIncidentStart(event.target.value)} /></label><span className="filter-separator">au</span><label className="date-filter"><input type="date" aria-label="Filtrer jusqu’à la date" value={incidentEnd} onChange={event => setIncidentEnd(event.target.value)} /></label>
            {(incidentSearch || incidentStatus !== 'Tous les statuts' || incidentType !== 'Tous les types' || incidentStart || incidentEnd) && (
              <button type="button" className="button light small-button" onClick={() => { setIncidentSearch(''); setIncidentStatus('Tous les statuts'); setIncidentType('Tous les types'); setIncidentStart(''); setIncidentEnd('') }}>
                <X size={13}/>Réinitialiser
              </button>
            )}
          </div>
          {renderIncidentTable()}<div className="table-footer">{filteredIncidents.length} enregistrement(s)</div>
        </section>}
        {(modules as readonly string[]).filter(name => name !== 'Incidents').includes(section) && <section className="panel module-panel">
          <div className="module-toolbar">{section === 'Cartouches (stock)' && <div className="tabs">{(['Stock', 'Mouvements de cartouches'] as const).map(tab => <button onClick={() => setStockTab(tab)} className={stockTab === tab ? 'tab active-tab' : 'tab'} key={tab}>{tab}</button>)}</div>}
            <div className="toolbar-actions"><label className="search-box compact-search"><Search size={15}/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Rechercher..." /></label>
              {section === 'Factures SONATEL' && <><button className="button light" onClick={() => showNotice('Le fichier Excel est prêt à être exporté depuis le module Rapports.')}><ArrowDownToLine size={15}/>Excel</button><button className="button light" onClick={() => setInvoiceImportOpen(true)}><Upload size={15}/>Importer</button></>}
              {section === 'Cartouches (stock)' && <button className="button light" onClick={() => showNotice('Import Excel indisponible dans ce prototype : aucune donnée n’a été modifiée.')}><Upload size={15}/>Importer</button>}
              <button className="button primary" onClick={() => openRecordEditor(section as ModuleName, undefined, section === 'Cartouches (stock)' && stockTab === 'Mouvements de cartouches' ? 'movements' : 'module')}><Plus size={15} />Nouveau</button>
            </div>
          </div>{renderModuleTable()}<div className="table-footer">{(section === 'Cartouches (stock)' && stockTab === 'Mouvements de cartouches' ? tonerMovements : operationalRecords[section as ModuleName]).length} enregistrement(s){isRemote ? ' synchronisé(s) en direct avec Firebase' : ' conservé(s) dans ce navigateur'}</div>
        </section>}
        {recordEditor && <OperationalRecordEditor editor={recordEditor} onChange={updatedEditor => setRecordEditor(updatedEditor)} onSave={saveOperationalRecord} onClose={() => setRecordEditor(null)} />}
        {isReport && <ReportsPanel
          user={user} isRemote={isRemote} showNotice={showNotice}
          reportType={reportType} setReportType={setReportType} frequency={frequency} setFrequency={value => { setFrequency(value); setPreviewReady(false) }}
          referenceDate={referenceDate} setReferenceDate={value => { setReferenceDate(value); setPreviewReady(false) }}
          customStart={customStart} setCustomStart={value => { setCustomStart(value); setPreviewReady(false) }} customEnd={customEnd} setCustomEnd={value => { setCustomEnd(value); setPreviewReady(false) }}
          chosenModules={chosenModules} setChosenModules={setChosenModules} previewReady={previewReady} setPreviewReady={setPreviewReady}
          includedSections={includedSections} setIncludedSections={setIncludedSections} validReportPeriod={validReportPeriod}
          reportFormat={reportFormat} setReportFormat={setReportFormat} reportPeriod={reportRangeLabel} reportIncidents={reportIncidents}
          reportData={reportData} reportAnalysis={reportAnalysis} onExport={downloadReport} onPrint={() => window.print()} />
        }
        {section === 'Assistant IA' && <section
          className={`panel assistant-panel ${assistantDragActive ? 'is-drop-active' : ''}`}
          onDragOver={event => { event.preventDefault(); if (canManageDocuments) setAssistantDragActive(true) }}
          onDragLeave={event => { if (event.currentTarget === event.target) setAssistantDragActive(false) }}
          onDrop={event => {
            event.preventDefault()
            setAssistantDragActive(false)
            if (canManageDocuments) void uploadTrainingFiles(Array.from(event.dataTransfer.files ?? []))
          }}
        ><div className="assistant-head"><div className="assistant-logo"><Sparkles size={21}/></div><div><h2>Assistant AGETIP · Serveur MCP</h2><p>Outils MCP en direct ({assistantToolsCount ?? 15} outils) sur {incidents.length} incident(s), tous les modules & {referenceDocuments.length} document(s) RAG</p></div><div className="assistant-head-right"><button type="button" className={`web-search-toggle ${assistantWebSearch ? 'is-active' : ''}`} onClick={() => setAssistantWebSearch(enabled => !enabled)} title="Autoriser l’outil MCP web_search à interroger des sources techniques externes"><Globe size={13}/><span>{assistantWebSearch ? 'Web actif' : 'Web désactivé'}</span></button><span className="status-pill"><span/>{assistantStatus}</span></div></div>
          {canManageDocuments && (
            <div className={`assistant-train-bar ${assistantDragActive ? 'is-dragging' : ''}`}>
              <CloudUpload size={15}/>
              <span>Glissez-déposez des documents ici (PDF, Word, Excel, TXT, MD) pour enrichir la base RAG du serveur MCP ({referenceDocuments.length} document(s) indexé(s)).</span>
              <label className="button light small-button">
                <Upload size={13}/>{uploadingDocs ? 'Indexation…' : 'Ajouter'}
                <input type="file" className="visually-hidden" multiple accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.txt,.md,.markdown" disabled={uploadingDocs} onChange={event => { const f = Array.from(event.target.files ?? []); event.target.value = ''; void uploadTrainingFiles(f) }}/>
              </label>
            </div>
          )}
          <div className="chat-history">{chat.map((message, index) => <div key={index} className={`chat-message ${message.role}`}><div className="chat-avatar">{message.role === 'assistant' ? <Sparkles size={15}/> : initials(profile.name)}</div><div className="chat-bubble"><div className="chat-text">{message.text}</div>{message.toolTraces?.length ? <details className="mcp-trace-box"><summary><Cpu size={13}/><span>{message.toolTraces.length} outil(s) MCP exécuté(s){message.meta?.model ? ` · ${message.meta.model}` : ''}</span></summary><ul>{message.toolTraces.map((trace, tIdx) => <li key={`${trace.tool}-${tIdx}`} className={trace.ok ? 'is-ok' : 'is-err'}><code>{trace.tool}</code><span>{trace.summary}</span><small>{trace.durationMs} ms</small></li>)}</ul></details> : null}{message.proposals?.length ? <div className="proposal-stack">{message.proposals.map(proposal => { const status = proposalStates[proposal.id]; return <div key={proposal.id} className={`proposal-card ${status ? `is-${status}` : ''}`}><div className="proposal-head"><strong>{proposal.title}</strong><span>{proposal.summary}</span></div><p className="proposal-reason">{proposal.reason}</p>{status === 'applied' ? <div className="proposal-badge is-applied"><Check size={13}/> Enregistré dans AGETIP</div> : status === 'dismissed' ? <div className="proposal-badge is-dismissed">Proposition ignorée</div> : <div className="proposal-actions"><button type="button" className="button primary small-button" onClick={() => { void applyAssistantProposal(proposal) }}><Check size={13}/> Valider et enregistrer</button><button type="button" className="button light small-button" onClick={() => editAssistantProposal(proposal)}><Pencil size={13}/> Modifier avant création</button><button type="button" className="button light small-button" onClick={() => setProposalStates(prev => ({ ...prev, [proposal.id]: 'dismissed' }))}>Ignorer</button></div>}</div> })}</div> : null}{message.sources?.length ? <div className="source-note"><BookOpenText size={13}/> Sources MCP : {message.sources.join(', ')}</div> : null}{message.webSources?.length ? <div className="web-sources-box"><Globe size={13}/><span>Sources Web externes :</span>{message.webSources.map(src => <a key={src.url} href={src.url} target="_blank" rel="noopener noreferrer" className="web-source-link">{src.title}<ExternalLink size={11}/></a>)}</div> : null}</div></div>)}{assistantLoading && <div className="chat-message assistant"><div className="chat-avatar"><Sparkles size={15}/></div><div className="chat-bubble">Le serveur MCP exécute les outils AGETIP et synthétise la réponse…</div></div>}</div>
          <div className="assistant-prompts" aria-label="Suggestions rapides">
            {[
              `Analyse les incidents de ${new Date().getFullYear()} : causes fréquentes, solutions qui ont marché et temps moyen de résolution.`,
              'Comment régler une panne réseau ou messagerie selon nos fiches d’incidents passées ?',
              'Fais un point complet sur les alertes critiques, équipements en panne, cartouches basses et maintenances à venir.',
              'Prépare une fiche d’incident pour une coupure climatisation sur CLIM-05 en salle serveur.',
            ].map(prompt => (
              <button key={prompt} type="button" className="assistant-prompt-chip" disabled={assistantLoading} onClick={() => { void sendChat(undefined, prompt) }}>
                <Zap size={12}/>
                <span>{prompt}</span>
              </button>
            ))}
          </div>
          <form className="chat-form" onSubmit={event => { void sendChat(event) }}><input value={chatInput} onChange={event => setChatInput(event.target.value)} placeholder="Demandez une analyse, un diagnostic, un contrôle SONATEL ou la création guidée d’une fiche…" /><button className="button primary" disabled={assistantLoading || !chatInput.trim()} type="submit"><ArrowDownToLine className="send-icon" size={16}/>{assistantLoading ? 'MCP…' : 'Envoyer'}</button></form>
          <div className="assistant-note"><ShieldCheck size={15}/>L’assistant interroge dynamiquement le serveur MCP AGETIP (RBAC appliqué par rôle, RAG hybride et validation humaine avant toute création). {isRemote ? 'Historique synchronisé avec votre compte.' : 'Historique local.'}</div>
        </section>}
        {section === 'Documents et outils' && <DocumentsPanel
          files={referenceDocuments}
          busy={uploadingDocs}
          showNotice={showNotice}
          isRemote={isRemote}
          canManage={canManageDocuments}
          onUploadFiles={uploadTrainingFiles}
          onDeleteFile={removeTrainingDocument}
        />}
        {section === 'Administration' && isAdminView && <div className="settings-stack admin-hub">
          <div className="admin-summary-strip">
            <div className={`admin-stat-pill ${pendingResetRequests.length ? 'is-alert' : ''}`}>
              <KeyRound size={17}/>
              <div><strong>{pendingResetRequests.length}</strong><span>Demande(s) de mot de passe en attente</span></div>
            </div>
            <div className="admin-stat-pill">
              <Sparkles size={17}/>
              <div><strong>{referenceDocuments.length}</strong><span>Document(s) d’entraînement IA</span></div>
            </div>
            <div className="admin-stat-pill">
              <AlertTriangle size={17}/>
              <div><strong>{incidents.length}</strong><span>Fiche(s) d’incidents analysables par l’IA</span></div>
            </div>
          </div>
          {isRemote ? <PasswordResetRequests/> : <section className="panel settings-panel"><h2>Demandes de réinitialisation de mot de passe</h2><p className="muted">Connectez Firebase pour recevoir et approuver en temps réel les demandes des collaborateurs AGETIP.</p></section>}
          {isRemote && user && <UserRoleManager currentUserId={user.uid}/>}
          <section className="panel settings-panel">
            <h2>Base d’entraînement IA & données locales</h2>
            <p className="muted">Déposez des procédures ou anciennes fiches dans Documents et outils pour enrichir l’assistant, ou transférez vos données locales vers Firebase.</p>
            <div className="page-heading-actions">
              <button className="button light" onClick={() => setSection('Documents et outils')}><CloudUpload size={15}/>Gérer les documents d’entraînement IA</button>
              <button className="button light" onClick={() => { setViewMode('user'); setSection('Tableau de bord') }}><UserRound size={15}/>Basculer en Vue Utilisateur</button>
              {isRemote && <button className="button primary" disabled={localMigrationRunning} onClick={() => { void migrateLocalData() }}>{localMigrationRunning ? 'Transfert en cours…' : 'Transférer les données locales'}</button>}
            </div>
          </section>
        </div>}
        {section === 'Paramètres' && <div className="settings-stack"><section className="panel settings-panel"><h2>Paramètres de l’espace</h2><p className="muted">Préférences et informations de configuration de la plateforme.</p><div className="settings-grid"><div className="setting-item"><strong>Organisation</strong><span>AGETIP</span></div><div className="setting-item"><strong>Langue</strong><span>Français</span></div><div className="setting-item"><strong>Stockage des incidents</strong><span>{isRemote ? 'Firebase (synchronisation en direct)' : 'Navigateur local / API locale'}</span></div><div className="setting-item"><strong>Assistant IA</strong><span>Ollama local · routage complet ({incidents.length} incidents, {referenceDocuments.length} docs)</span></div></div>{isAdmin && <div className="page-heading-actions"><button className="button primary" onClick={() => { setViewMode('admin'); setSection('Administration') }}><ShieldCheck size={15}/>Ouvrir l’Espace Administratrice</button>{isRemote && <button className="button light" disabled={localMigrationRunning} onClick={() => { void migrateLocalData() }}>{localMigrationRunning ? 'Transfert en cours…' : 'Transférer les données locales'}</button>}</div>}{!isAdmin && isRemote && <p className="muted">L’administration des comptes et des réinitialisations est réservée aux administrateurs.</p>}{!isRemote && <button className="button light" onClick={() => { localStorage.removeItem('agetip-incidents'); localStorage.removeItem('agetip-operational-records'); localStorage.removeItem('agetip-toner-movements'); setIncidents(initialIncidents); setOperationalRecords(initialOperationalRecords); setTonerMovements(initialTonerMovements); showNotice('Les données locales ont été restaurées depuis les exemples.') }}>Restaurer les données de démonstration</button>}</section>{isRemote && isAdminView && user && <UserRoleManager currentUserId={user.uid}/>}{isRemote && isAdminView && <PasswordResetRequests/>}</div>}
      </div>
    </main>
    <datalist id="agetip-personnel-list">
      {personnel.map(person => <option key={person.id} value={person.name}>{person.department || person.email}</option>)}
    </datalist>
    <datalist id="agetip-toner-list">
      {operationalRecords['Cartouches (stock)'].map(item => <option key={item.reference} value={`${item.reference} — ${item.designation}`} />)}
    </datalist>
    <CommandPalette
      open={commandOpen}
      onClose={() => setCommandOpen(false)}
      incidents={incidents}
      operationalRecords={operationalRecords}
      personnel={personnel}
      onOpenIncident={setSelectedIncident}
      onCreateIncident={() => { setSection('Incidents'); setSelectedIncident(emptyIncident()) }}
      onOpenRecord={(moduleName, record) => openRecordEditor(moduleName, record)}
      onCreateMaintenance={() => { setSection('Maintenances'); openRecordEditor('Maintenances') }}
      onImportInvoices={() => { setSection('Factures SONATEL'); setInvoiceImportOpen(true) }}
      onNavigate={navigateWithFilter}
    />
    {invoiceImportOpen && <InvoiceImportDialog existingRecords={operationalRecords['Factures SONATEL']} onClose={() => setInvoiceImportOpen(false)} onConfirm={saveImportedInvoices} />}
    {incidentImportOpen && <IncidentImportDialog existingIncidents={incidents} onClose={() => setIncidentImportOpen(false)} onConfirm={saveImportedIncidents} />}
    {selectedIncident && <IncidentDrawer incident={selectedIncident} devices={operationalRecords['Parc informatique']} airConditioners={operationalRecords.Climatisation} isExisting={incidents.some(item => item.id === selectedIncident.id)} setIncident={setSelectedIncident} onClose={() => setSelectedIncident(null)} onSave={saveIncident} onDelete={() => { void deleteIncident() }} onPrint={() => { try { printIncidentSheet(selectedIncident) } catch (error) { console.error(error); showNotice('Impossible d’ouvrir la fenêtre d’impression.') } }} onWord={async () => { try { const { exportIncidentWord } = await import('./reportExports'); await exportIncidentWord(selectedIncident); showNotice('La fiche officielle d’incident Word a été générée.') } catch (error) { console.error(error); showNotice('Impossible de générer le document Word officiel.') } }} />}
    {profileOpen && <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) { setProfileOpen(false); setLogoutConfirm(false) } }}>
      <section className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title">
        <div className="profile-modal-heading"><div className="profile-modal-avatar">{initials(profile.name)}</div><div><h2 id="profile-title">Mon profil</h2><p>Informations de votre compte AGETIP</p></div><button className="icon-button" onClick={() => { setProfileOpen(false); setLogoutConfirm(false) }} aria-label="Fermer le profil"><X size={18}/></button></div>
        {!logoutConfirm ? <form className="profile-form" onSubmit={saveProfile}>
          <label className="field-label">Nom et prénom<input required maxLength={80} value={profileDraft.name} onChange={event => setProfileDraft({ ...profileDraft, name: event.target.value })}/></label>
          <label className="field-label">Adresse e-mail<input type="email" required maxLength={120} value={profileDraft.email} onChange={event => setProfileDraft({ ...profileDraft, email: event.target.value })}/></label>
          <div className="profile-readonly"><span>Fonction</span><strong>{profile.jobTitle}</strong></div>
          <div className="profile-security"><ShieldCheck size={16}/><span>{isRemote ? `Compte Firebase authentifié · rôle : ${profile.jobTitle}.` : 'Les informations du profil sont conservées localement dans ce prototype.'}</span></div>
          <div className="profile-modal-actions"><button type="button" className="button light" onClick={() => { setProfileOpen(false); setSection('Paramètres') }}>Paramètres</button><div/><button type="button" className="button danger-outline" onClick={() => setLogoutConfirm(true)}><LogOut size={14}/>Déconnexion</button><button type="submit" className="button primary"><Check size={14}/>Enregistrer</button></div>
        </form> : <div className="logout-confirm"><div className="logout-icon"><LogOut size={20}/></div><h3>Se déconnecter ?</h3><p>{isRemote ? 'Vous serez déconnecté de votre compte AGETIP.' : 'Voulez-vous fermer cette session de démonstration ?'}</p><div className="profile-modal-actions"><button className="button light" onClick={() => setLogoutConfirm(false)}>Annuler</button><div/><button className="button danger-outline" onClick={async () => { if (isRemote && auth) { try { await signOut(auth) } catch (error) { console.error('Échec de la déconnexion Firebase.', error); showNotice('Impossible de vous déconnecter. Réessayez.'); return } } setProfileOpen(false); setLogoutConfirm(false); if (!isRemote) showNotice('Session de démonstration fermée.') }}><LogOut size={14}/>Confirmer</button></div></div>}
      </section>
    </div>}
    {notice && <div className="toast" role="status"><Check size={16}/>{notice}<button className="icon-button" onClick={() => setNotice('')} aria-label="Fermer"><X size={15}/></button></div>}
  </div>
}

function Dashboard({
  incidents,
  records,
  personnelCount,
  assistantStatus,
  isLive,
  setSection,
  openIncident,
  onNewIncident,
  onImportInvoices,
  onNewMaintenance,
  onNewTonerMovement,
  onOpenRecord,
  onFilterIncidentsMonth,
}: {
  incidents: Incident[]
  records: Record<ModuleName, EditableRecord[]>
  personnelCount: number
  assistantStatus: string
  isLive: boolean
  setSection: (section: Section) => void
  openIncident: (incident: Incident) => void
  onNewIncident: () => void
  onImportInvoices: () => void
  onNewMaintenance: () => void
  onNewTonerMovement: () => void
  onOpenRecord: (moduleName: ModuleName, record: EditableRecord) => void
  onFilterIncidentsMonth: (monthKey: string) => void
}) {
  const [dashboardTab, setDashboardTab] = useState<'overview' | 'incidents' | 'deadlines' | 'invoices'>('overview')
  const open = incidents.filter(incident => !incident.closed)
  const today = localDateValue()
  const nextMonth = new Date(`${today}T12:00:00`)
  nextMonth.setDate(nextMonth.getDate() + 30)
  const maintenanceUpcoming = records.Maintenances
    .filter(item => item.date >= today && item.date <= localDateValue(nextMonth) && item.status !== 'Terminée')
    .sort((a, b) => a.date.localeCompare(b.date))
  const lowStock = records['Cartouches (stock)'].filter(item => Number(item.stock) <= Number(item.minimumStock))
  const brokenRecords = records['Parc informatique'].filter(item => item.status === 'En panne')
  const operationalDevices = records['Parc informatique'].filter(item => item.status === 'En service')
  const pendingAirConditioners = records.Climatisation.filter(item => item.status === 'À traiter' || item.status === 'En panne')
  const pendingInvoices = records['Factures SONATEL'].filter(item => item.status === 'À valider')
  const monthInvoices = records['Factures SONATEL'].filter(invoice => invoice.date.slice(0, 7) === today.slice(0, 7))
  const monthInvoicesTotal = monthInvoices.reduce((total, item) => total + (Number(item.amount) || 0), 0)
  const allInvoicesTotal = records['Factures SONATEL'].reduce((total, item) => total + (Number(item.amount) || 0), 0)

  const critical = open.filter(item => item.classification === 'Critique').length
  const major = open.filter(item => item.classification === 'Majeur').length
  const minor = open.filter(item => item.classification === 'Mineur').length
  const closed = incidents.length - open.length
  const ringTotal = Math.max(1, incidents.length)
  const ringCriticalEnd = (critical / ringTotal) * 100
  const ringMajorEnd = ringCriticalEnd + (major / ringTotal) * 100
  const ringMinorEnd = ringMajorEnd + (minor / ringTotal) * 100
  const ringStyle = {
    background: incidents.length
      ? `conic-gradient(#bf3a35 0 ${ringCriticalEnd}%, #df7c20 ${ringCriticalEnd}% ${ringMajorEnd}%, #f3c51b ${ringMajorEnd}% ${ringMinorEnd}%, #087743 ${ringMinorEnd}% 100%)`
      : '#e7f0ea',
  }

  const now = new Date()
  const monthlyTrend = Array.from({ length: 6 }, (_, index) => {
    const month = new Date(now.getFullYear(), now.getMonth() - 5 + index, 1)
    const key = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`
    const matching = incidents.filter(incident => incident.reportedAt.slice(0, 7) === key)
    return {
      key,
      label: month.toLocaleDateString('fr-FR', { month: 'short' }).replace('.', ''),
      count: matching.length,
      openCount: matching.filter(item => !item.closed).length,
      isCurrent: index === 5,
    }
  })
  const maxTrend = Math.max(1, ...monthlyTrend.map(month => month.count))

  const alerts = [
    ...(critical ? [{ title: `${critical} incident(s) critique(s) en cours`, detail: open.filter(i => i.classification === 'Critique').slice(0, 2).map(item => `${item.id} · ${item.description}`).join(' — '), tone: 'danger' as const, icon: AlertTriangle, action: () => setSection('Incidents') }] : []),
    ...(brokenRecords.length ? [{ title: `${brokenRecords.length} équipement(s) en panne`, detail: brokenRecords.slice(0, 2).map(item => `${item.reference} (${item.designation})`).join(' · '), tone: 'danger' as const, icon: Computer, action: () => setSection('Parc informatique') }] : []),
    ...(lowStock.length ? [{ title: `${lowStock.length} cartouche(s) sous le seuil`, detail: lowStock.slice(0, 2).map(item => `${item.designation} (${item.stock})`).join(' · '), tone: 'warning' as const, icon: Boxes, action: () => setSection('Cartouches (stock)') }] : []),
    ...(pendingAirConditioners.length ? [{ title: `${pendingAirConditioners.length} climatisation(s) à traiter`, detail: pendingAirConditioners.slice(0, 2).map(item => item.designation).join(' · '), tone: 'warning' as const, icon: AirVent, action: () => setSection('Climatisation') }] : []),
    ...(pendingInvoices.length ? [{ title: `${pendingInvoices.length} facture(s) SONATEL à valider`, detail: pendingInvoices.slice(0, 2).map(item => item.reference).join(' · '), tone: 'info' as const, icon: FileText, action: () => setSection('Factures SONATEL') }] : []),
  ]

  const recentInvoices = [...records['Factures SONATEL']]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5)

  return <div className="agetip-dashboard">
    <div className="dashboard-quick-strip" aria-label="Actions rapides">
      <button type="button" className="quick-action-pill is-primary" onClick={onNewIncident}><Plus size={14}/><span>Déclarer un incident</span></button>
      <button type="button" className="quick-action-pill" onClick={onImportInvoices}><Upload size={14}/><span>Importer factures</span></button>
      <button type="button" className="quick-action-pill" onClick={onNewMaintenance}><CalendarDays size={14}/><span>Planifier maintenance</span></button>
      <button type="button" className="quick-action-pill" onClick={onNewTonerMovement}><Boxes size={14}/><span>Mouvement cartouche</span></button>
      <button type="button" className="quick-action-pill" onClick={() => setSection('Rapports')}><FileChartColumn size={14}/><span>Générer rapport</span></button>
      <button type="button" className="quick-action-pill is-ai" onClick={() => setSection('Assistant IA')}><Sparkles size={14}/><span>Assistant IA</span></button>
    </div>

    <div className="dashboard-showcase-grid">
      <button type="button" className="dashboard-feature-card" onClick={() => setSection('Incidents')}>
        <div className="dashboard-feature-orb" aria-hidden="true"/>
        <div className="dashboard-feature-top">
          <span className="dashboard-feature-icon"><Activity size={18}/></span>
          <span className="dashboard-live-tag"><i/>{isLive ? 'TEMPS RÉEL' : 'MODE LOCAL'}</span>
        </div>
        <span className="dashboard-feature-label">Incidents à traiter</span>
        <strong className="dashboard-feature-value">{open.length}</strong>
        <div className="dashboard-feature-breakdown">
          <span>{critical} critique(s)</span>
          <span>·</span>
          <span>{major} majeur(s)</span>
          <span>·</span>
          <span>{closed} clôturé(s)</span>
        </div>
        <div className="dashboard-feature-foot">
          <span>Accéder au suivi des incidents</span>
          <ArrowUpRight size={15}/>
        </div>
      </button>

      <section className="panel dashboard-chart-card">
        <div className="dashboard-card-heading">
          <div>
            <h2>Activité incidents · 6 derniers mois</h2>
            <p>Cliquez sur un mois pour filtrer les incidents correspondants</p>
          </div>
          <button type="button" onClick={() => setSection('Incidents')} aria-label="Voir tous les incidents"><ArrowUpRight size={14}/></button>
        </div>
        <div className="dashboard-bars">
          <div className="dashboard-chart-scale"><span>{maxTrend}</span><span>{Math.ceil(maxTrend / 2)}</span><span>0</span></div>
          <div className="dashboard-bars-plot">
            <span className="dashboard-chart-gridline grid-0"/><span className="dashboard-chart-gridline grid-1"/><span className="dashboard-chart-gridline grid-2"/>
            {monthlyTrend.map(month => (
              <button
                type="button"
                key={month.key}
                className="dashboard-bar-column is-clickable"
                onClick={() => onFilterIncidentsMonth(month.key)}
                title={`${month.label} : ${month.count} incident(s) dont ${month.openCount} ouvert(s)`}
              >
                <span className="dashboard-bar-value">{month.count}</span>
                <span className="dashboard-bar-track">
                  <b className={month.isCurrent ? 'current' : ''} style={{ height: month.count ? `${Math.max(12, Math.round((month.count / maxTrend) * 100))}%` : '3px' }}/>
                </span>
                <small>{month.label}</small>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="panel dashboard-ring-panel">
        <div className="dashboard-card-heading">
          <div>
            <h2>Criticité des incidents</h2>
            <p>Répartition globale des tickets</p>
          </div>
          <button type="button" onClick={() => setSection('Incidents')} aria-label="Voir les incidents"><ArrowUpRight size={14}/></button>
        </div>
        <div className="dashboard-ring-layout">
          <div className="ring-legend ring-legend-left">
            <span><i className="red"/><strong>{critical}</strong><small>Critiques</small></span>
            <span><i className="orange"/><strong>{major}</strong><small>Majeurs</small></span>
          </div>
          <div className="dashboard-donut" style={ringStyle} role="img" aria-label={`${incidents.length} incidents au total`}>
            <div><strong>{incidents.length}</strong><span>INCIDENTS</span></div>
          </div>
          <div className="ring-legend ring-legend-right">
            <span><i className="yellow"/><strong>{minor}</strong><small>Mineurs</small></span>
            <span><i className="green"/><strong>{closed}</strong><small>Clôturés</small></span>
          </div>
        </div>
      </section>
    </div>

    <div className="stats-grid">
      <button type="button" className="stat-card green" onClick={() => setSection('Factures SONATEL')}>
        <span className="stat-title">Factures SONATEL</span>
        <strong>{records['Factures SONATEL'].length}</strong>
        <small>{(monthInvoicesTotal || allInvoicesTotal).toLocaleString('fr-FR')} FCFA · {pendingInvoices.length} à valider</small>
        <FileText className="stat-icon" size={18}/>
        <ChevronRight className="stat-arrow" size={14}/>
      </button>
      <button type="button" className="stat-card blue" onClick={() => setSection('Parc informatique')}>
        <span className="stat-title">Parc informatique</span>
        <strong>{operationalDevices.length}/{records['Parc informatique'].length}</strong>
        <small>{brokenRecords.length ? `${brokenRecords.length} équipement(s) en panne` : 'Tous en service'}</small>
        <Computer className="stat-icon" size={18}/>
        <ChevronRight className="stat-arrow" size={14}/>
      </button>
      <button type="button" className={`stat-card ${lowStock.length ? 'amber' : 'green'}`} onClick={() => setSection('Cartouches (stock)')}>
        <span className="stat-title">Stock cartouches</span>
        <strong>{records['Cartouches (stock)'].length}</strong>
        <small>{lowStock.length ? `${lowStock.length} référence(s) sous le seuil` : 'Niveaux de stock optimaux'}</small>
        <Boxes className="stat-icon" size={18}/>
        <ChevronRight className="stat-arrow" size={14}/>
      </button>
      <button type="button" className="stat-card amber" onClick={() => setSection('Maintenances')}>
        <span className="stat-title">Maintenances · 30 jours</span>
        <strong>{maintenanceUpcoming.length}</strong>
        <small>{maintenanceUpcoming[0] ? `Prochaine : ${new Date(`${maintenanceUpcoming[0].date}T12:00:00`).toLocaleDateString('fr-FR')}` : `${personnelCount} collaborateur(s) actifs`}</small>
        <CalendarDays className="stat-icon" size={18}/>
        <ChevronRight className="stat-arrow" size={14}/>
      </button>
    </div>

    <div className="dashboard-detail-grid">
      <section className="panel dashboard-control-panel">
        <div className="dashboard-tabs" role="tablist" aria-label="Suivi du tableau de bord">
          <button type="button" role="tab" aria-selected={dashboardTab === 'overview'} className={dashboardTab === 'overview' ? 'active' : ''} onClick={() => setDashboardTab('overview')}>Suivi opérationnel</button>
          <button type="button" role="tab" aria-selected={dashboardTab === 'incidents'} className={dashboardTab === 'incidents' ? 'active' : ''} onClick={() => setDashboardTab('incidents')}>Incidents en cours <span className="dashboard-tab-count">{open.length}</span></button>
          <button type="button" role="tab" aria-selected={dashboardTab === 'deadlines'} className={dashboardTab === 'deadlines' ? 'active' : ''} onClick={() => setDashboardTab('deadlines')}>Échéances <span className="dashboard-tab-count">{maintenanceUpcoming.length}</span></button>
          <button type="button" role="tab" aria-selected={dashboardTab === 'invoices'} className={dashboardTab === 'invoices' ? 'active' : ''} onClick={() => setDashboardTab('invoices')}>Factures récentes <span className="dashboard-tab-count">{recentInvoices.length}</span></button>
        </div>
        {dashboardTab === 'overview' && <div className="dashboard-control-layout" role="tabpanel">
          <div className="dashboard-progress-summary"><strong>{incidents.length ? Math.round((closed / incidents.length) * 100) : 0}%</strong><span>Incidents clôturés</span><small>{closed} sur {incidents.length}</small></div>
          <div className="dashboard-progress-list">
            {[
              { title: 'Incidents résolus', section: 'Incidents' as Section, done: incidents.length - open.length, total: incidents.length },
              { title: 'Factures traitées', section: 'Factures SONATEL' as Section, done: records['Factures SONATEL'].filter(item => item.status !== 'À valider').length, total: records['Factures SONATEL'].length },
              { title: 'Parc opérationnel', section: 'Parc informatique' as Section, done: records['Parc informatique'].filter(item => item.status !== 'En panne').length, total: records['Parc informatique'].length },
              { title: 'Maintenances réalisées', section: 'Maintenances' as Section, done: records.Maintenances.filter(item => item.status === 'Terminée').length, total: records.Maintenances.length },
              { title: 'Climatisation OK', section: 'Climatisation' as Section, done: records.Climatisation.filter(item => item.status === 'Opérationnel').length, total: records.Climatisation.length },
            ].map(item => {
              const percent = item.total ? Math.round((item.done / item.total) * 100) : 0
              return <button key={item.title} onClick={() => setSection(item.section)}><span>{item.title}</span><i><b style={{ width: `${percent}%` }}/></i><strong>{percent}%</strong></button>
            })}
          </div>
        </div>}
        {dashboardTab === 'incidents' && <div className="dashboard-tab-content" role="tabpanel">
          {open.length ? open.slice(0, 5).map(incident => <button className="dashboard-tab-row" key={incident.id} onClick={() => openIncident(incident)}><span className={`dashboard-tab-dot ${incident.classification.toLocaleLowerCase('fr-FR')}`}/><span className="dashboard-tab-row-copy"><strong>{incident.description}</strong><small>{incident.id} · {incident.equipment || incident.type} · {incident.reporter}</small></span><span className={`badge ${incident.classification.toLocaleLowerCase('fr-FR')}`}>{incident.classification}</span><ChevronRight size={14}/></button>) : <div className="dashboard-tab-empty"><ShieldCheck size={19}/><span>Aucun incident en cours</span></div>}
          {open.length > 5 && <button className="dashboard-tab-more" onClick={() => setSection('Incidents')}>Voir les {open.length} incidents <ChevronRight size={13}/></button>}
        </div>}
        {dashboardTab === 'deadlines' && <div className="dashboard-tab-content" role="tabpanel">
          {maintenanceUpcoming.length ? maintenanceUpcoming.slice(0, 5).map(item => <button className="dashboard-tab-row" key={item.reference} onClick={() => onOpenRecord('Maintenances', item)}><span className="dashboard-deadline-date"><strong>{new Date(`${item.date}T12:00:00`).getDate()}</strong><small>{new Date(`${item.date}T12:00:00`).toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '')}</small></span><span className="dashboard-tab-row-copy"><strong>{item.designation}</strong><small>{item.reference} · {item.status}</small></span><ChevronRight size={14}/></button>) : <div className="dashboard-tab-empty"><CalendarDays size={19}/><span>Aucune échéance prévue dans les 30 prochains jours</span></div>}
        </div>}
        {dashboardTab === 'invoices' && <div className="dashboard-tab-content" role="tabpanel">
          {recentInvoices.length ? recentInvoices.map(invoice => (
            <button className="dashboard-tab-row" key={invoice.reference} onClick={() => onOpenRecord('Factures SONATEL', invoice)}>
              <span className="dashboard-tab-row-copy">
                <strong>{invoice.reference} — {invoice.designation}</strong>
                <small>{invoice.period || invoice.date} · {Number(invoice.amount || 0).toLocaleString('fr-FR')} FCFA</small>
              </span>
              <span className={`badge ${invoice.status.toLowerCase().replaceAll(' ', '-')}`}>{invoice.status}</span>
              <ChevronRight size={14}/>
            </button>
          )) : <div className="dashboard-tab-empty"><FileText size={19}/><span>Aucune facture enregistrée</span></div>}
        </div>}
      </section>

      <section className="panel dashboard-alert-panel">
        <div className="dashboard-panel-title"><h2>Points de vigilance & IA</h2><span className={`highlights-count ${alerts.length ? 'has-alerts' : ''}`}>{alerts.length}</span></div>
        <button className="dashboard-assistant-card" onClick={() => setSection('Assistant IA')}><span className="dashboard-assistant-icon"><Sparkles size={17}/></span><span><strong>Assistant IA AGETIP</strong><small><i/> {assistantStatus}</small></span><ChevronRight size={14}/></button>
        <div className="dashboard-news-list">
          {alerts.length ? alerts.slice(0, 4).map((alert, index) => (
            <button key={`${alert.title}-${index}`} className={`alert-feed-item ${alert.tone}`} onClick={alert.action}>
              <span className={`alert-feed-dot ${alert.tone}`}><alert.icon size={13}/></span>
              <span className="alert-feed-copy">
                <strong>{alert.title}</strong>
                <small>{alert.detail || 'Ouvrir le module concerné'}</small>
              </span>
              <ChevronRight size={13}/>
            </button>
          )) : (
            <button onClick={() => setSection('Incidents')}>
              <strong>Tous les voyants sont au vert</strong>
              <small>Aucune alerte opérationnelle critique détectée.</small>
            </button>
          )}
        </div>
      </section>
    </div>
  </div>
}

function OperationalRecordEditor({ editor, onChange, onSave, onClose }: {
  editor: RecordEditorState
  onChange: (editor: RecordEditorState) => void
  onSave: (event: FormEvent<HTMLFormElement>) => void
  onClose: () => void
}) {
  const statusOptions = editor.collection === 'movements'
    ? ['Entrée', 'Sortie', 'Ajustement']
    : editor.module === 'Factures SONATEL'
      ? ['À valider', 'Traitée', 'Rejetée']
      : editor.module === 'Cartouches (stock)'
        ? ['OK', 'À commander', 'Rupture']
        : editor.module === 'Parc informatique'
          ? ['En service', 'En panne', 'En maintenance', 'Réformé']
          : editor.module === 'Climatisation'
            ? ['Opérationnel', 'À traiter', 'En panne', 'Hors service']
            : ['Planifiée', 'À venir', 'Terminée', 'Annulée']
  const updateField = (key: string, value: string) => onChange({ ...editor, record: { ...editor.record, [key]: value } })
  const title = editor.originalReference ? 'Modifier un enregistrement' : 'Nouvel enregistrement'
  return <div className="drawer-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <aside className="incident-drawer">
      <div className="drawer-heading"><div><h2>{title}</h2><p>{editor.module}{editor.collection === 'movements' ? ' · mouvements de cartouches (stock ajusté automatiquement)' : ''}</p></div><button className="icon-button" onClick={onClose} aria-label="Fermer"><X size={19}/></button></div>
      <form className="incident-form" onSubmit={onSave}>
        <div className="field-grid">{Object.entries(editor.record).map(([key, value]) => {
          const label = recordLabels[key] ?? key
          const required = key === 'reference' || key === 'designation'
          const inputType = key === 'date' ? 'date' : key === 'amount' || key === 'stock' || key === 'minimumStock' || key === 'quantity' ? 'number' : 'text'
          const listId = key === 'holder' || key === 'reason'
            ? 'agetip-personnel-list'
            : editor.collection === 'movements' && key === 'designation'
              ? 'agetip-toner-list'
              : undefined
          if (key === 'status' || key === 'movement') {
            return <label className="field-label" key={key}>{label}{required && <b> *</b>}<select required={required} value={value} onChange={event => updateField(key, event.target.value)}>{statusOptions.map(option => <option key={option}>{option}</option>)}</select></label>
          }
          return <label className="field-label" key={key}>{label}{required && <b> *</b>}<input type={inputType} list={listId} min={key === 'quantity' ? '1' : inputType === 'number' ? '0' : undefined} step={key === 'amount' ? '0.01' : key === 'stock' || key === 'minimumStock' || key === 'quantity' ? '1' : undefined} required={required || key === 'date' || key === 'amount'} value={value} onChange={event => updateField(key, event.target.value)}/></label>
        })}</div>
        <div className="drawer-footer"><div/><button type="button" className="button light" onClick={onClose}>Annuler</button><button type="submit" className="button primary"><Check size={15}/>Enregistrer</button></div>
      </form>
    </aside>
  </div>
}

function ReportsPanel(props: {
  user: User | null; isRemote: boolean; showNotice: (message: string) => void
  reportType: ReportType; setReportType: (value: ReportType) => void; frequency: Frequency; setFrequency: (value: Frequency) => void
  referenceDate: string; setReferenceDate: (value: string) => void; customStart: string; setCustomStart: (value: string) => void
  customEnd: string; setCustomEnd: (value: string) => void; chosenModules: ModuleName[]; setChosenModules: (value: ModuleName[]) => void
  includedSections: ReportSection[]; setIncludedSections: (value: ReportSection[]) => void; validReportPeriod: boolean
  previewReady: boolean; setPreviewReady: (value: boolean) => void; reportFormat: ReportFormat; setReportFormat: (value: ReportFormat) => void
  reportPeriod: string; reportIncidents: Incident[]; reportData: Record<string, string>[]; reportAnalysis: ReportAnalysis; onExport: () => void; onPrint: () => void
}) {
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [history, setHistory] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('agetip-report-history') ?? '[]') as string[]
    } catch (error) {
      console.error('L’historique local des rapports est illisible.', error)
      return []
    }
  })
  useEffect(() => {
    if (!props.isRemote || !props.user) return
    let active = true
    void loadUserRecord<{ entries?: string[] }>('report_history', props.user.uid)
      .then(record => {
        if (active && Array.isArray(record?.entries)) setHistory(record.entries)
      })
      .catch(error => {
        console.error('Impossible de charger l’historique des rapports.', error)
        if (active) props.showNotice('Impossible de charger l’historique des rapports.')
      })
    return () => { active = false }
  }, [props.isRemote, props.user?.uid])
  const formats: ReportFormat[] = ['PDF', 'Word (.docx)', 'Excel (.xlsx)', 'PowerPoint (.pptx)', 'Image PNG', 'Image JPG']
  const toggleModule = (name: ModuleName) => props.setChosenModules(props.chosenModules.includes(name) ? props.chosenModules.filter(item => item !== name) : [...props.chosenModules, name])
  const sectionOptions: ReportSection[] = ['Indicateurs clés', 'Graphiques', 'Répartitions détaillées', 'Détail des enregistrements', 'Conclusions']
  const toggleSection = (name: ReportSection) => props.setIncludedSections(props.includedSections.includes(name) ? props.includedSections.filter(item => item !== name) : [...props.includedSections, name])
  async function preparePreview() {
    if (!props.validReportPeriod) return
    props.setPreviewReady(true)
    const entry = `${props.reportType} · ${props.reportPeriod} · ${new Date().toLocaleDateString('fr-FR')}`
    const nextHistory = [entry, ...history].slice(0, 10)
    setHistory(nextHistory)
    try {
      localStorage.setItem('agetip-report-history', JSON.stringify(nextHistory))
    } catch (error) {
      console.error('Impossible d’enregistrer l’historique local des rapports.', error)
    }
    if (props.isRemote && props.user) {
      try {
        await saveUserRecord('report_history', props.user.uid, { entries: nextHistory })
      } catch (error) {
        console.error('Impossible d’enregistrer l’historique Firebase des rapports.', error)
        props.showNotice('Aperçu généré, mais son historique n’a pas pu être synchronisé.')
      }
    }
  }
  const periodTitle = props.frequency === 'Mensuel' ? new Date(`${props.referenceDate}T12:00:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) : props.reportPeriod
  return <div className="reports-layout">
    <section className="panel report-controls"><h2>Configurer le rapport</h2>
      <div className="form-step"><label className="step-label"><span>1</span>Type de rapport</label><select className="form-control" value={props.reportType} onChange={event => { props.setReportType(event.target.value as ReportType); props.setPreviewReady(false) }}>{reportTypes.map(type => <option key={type}>{type}</option>)}</select>
        {props.reportType === 'Rapport général' || props.reportType === 'Rapport consolidé' ? <div className="check-list">{reportsModules.map(name => <label key={name}><input type="checkbox" checked={props.chosenModules.includes(name)} onChange={() => toggleModule(name)} />{name}</label>)}</div> : null}
      </div>
      <div className="form-step"><label className="step-label"><span>2</span>Période</label><select className="form-control" value={props.frequency} onChange={event => props.setFrequency(event.target.value as Frequency)}>{frequencies.map(item => <option key={item}>{item}</option>)}</select>
        {props.frequency === 'Période personnalisée' ? <div className="date-range"><label>Du<input className="form-control" type="date" value={props.customStart} onChange={event => props.setCustomStart(event.target.value)} /></label><label>Au<input className="form-control" type="date" value={props.customEnd} onChange={event => props.setCustomEnd(event.target.value)} /></label></div>
          : <label className="sub-label">Date de référence<input className="form-control" type="date" value={props.referenceDate} onChange={event => props.setReferenceDate(event.target.value)} /></label>}
        <p className={`period-hint ${props.validReportPeriod ? '' : 'period-error'}`}><CalendarDays size={13}/>{props.validReportPeriod ? `Période calculée : ${props.reportPeriod}` : 'Vérifiez les dates de la période personnalisée.'}</p>
      </div>
      <div className="form-step"><button className="step-toggle" onClick={() => setFiltersOpen(!filtersOpen)}><span className="step-label"><span>3</span>Filtres et sections</span><ChevronDown size={15}/></button>
        {filtersOpen && <div className="check-list">{sectionOptions.map(name => <label key={name}><input type="checkbox" checked={props.includedSections.includes(name)} onChange={() => toggleSection(name)}/>{`Inclure ${name.toLocaleLowerCase('fr-FR')}`}</label>)}</div>}
        {!filtersOpen && <button className="text-link customize-link" onClick={() => setFiltersOpen(true)}>Personnaliser les sections</button>}
      </div>
      <div className="form-step"><label className="step-label"><span>4</span>Prévisualiser</label><button className="button primary full-button" disabled={!props.validReportPeriod} onClick={preparePreview}><FileChartColumn size={16}/>Générer la prévisualisation</button></div>
      <div className="form-step"><label className="step-label"><span>5</span>Format d’export</label><div className="format-options">{formats.map(format => <button key={format} onClick={() => props.setReportFormat(format)} className={`format-chip ${props.reportFormat === format ? 'selected' : ''}`}>{format}</button>)}</div>
        <div className="export-actions"><button className="button primary" disabled={!props.previewReady} onClick={props.onExport}><ArrowDownToLine size={15}/>Télécharger</button><button className="button light" disabled={!props.previewReady} onClick={props.onPrint}><Printer size={15}/>Imprimer</button></div>
      </div>
      {history.length > 0 && <div className="report-history"><strong>Aperçus consultés récemment</strong><p className="history-note">{props.isRemote ? 'Historique synchronisé avec votre compte ; les fichiers ne sont pas archivés.' : 'Historique conservé sur cet appareil ; les fichiers ne sont pas archivés.'}</p>{history.slice(0, 3).map((entry, index) => <div className="history-entry" key={`${entry}-${index}`}><FileText size={14}/><span>{entry}</span></div>)}</div>}
    </section>
    <section id="report-preview" className="panel report-preview">
      <div className="report-brand">AGETIP <span>· INFORMATIQUE & TECHNIQUE</span></div><h2>{props.reportType}</h2><p className="report-period"><strong>Période couverte :</strong> {periodTitle} <span>·</span> Généré le {new Date().toLocaleDateString('fr-FR')}</p><p className="report-data-note">Données de démonstration — ne pas utiliser comme rapport opérationnel.</p>
      {!props.previewReady && <div className="preview-prompt"><FileChartColumn size={30}/><strong>Votre aperçu apparaîtra ici</strong><span>Configurez les options à gauche, puis générez la prévisualisation.</span></div>}
      {props.previewReady && <>
        {props.includedSections.includes('Indicateurs clés') && <div className="report-section"><h3>{props.reportAnalysis.chartTitle} — indicateurs</h3><div className="metric-grid">{props.reportAnalysis.metrics.map(([label, value]) => <div key={label}><span>{label}</span><strong className="small-value">{value}</strong></div>)}</div></div>}
        {props.includedSections.includes('Graphiques') && <div className="report-section"><h3>{props.reportAnalysis.chartTitle}</h3><p className="chart-caption">Répartition calculée à partir des enregistrements inclus dans ce rapport</p><div className="report-chart">{props.reportAnalysis.chartData.length ? props.reportAnalysis.chartData.map(([label, count]) => <div className="report-bar-column" key={label}><span>{count}</span><div className="report-bar" style={{ height: `${Math.max(8, count / Math.max(...props.reportAnalysis.chartData.map(([, value]) => value)) * 100)}%` }}/><small>{label}</small></div>) : <p className="empty-chart">Aucune donnée détaillée pour cette période.</p>}</div></div>}
        {props.includedSections.includes('Répartitions détaillées') && props.reportAnalysis.detailTables?.length ? <div className="report-breakdowns">{props.reportAnalysis.detailTables.map(table => <div className="report-breakdown" key={table.title}><h3>{table.title}</h3>{table.rows.length ? <table><tbody>{table.rows.map(([label, value]) => <tr key={label}><th>{label}</th><td>{value}</td></tr>)}</tbody></table> : <p className="empty-chart">Aucune donnée disponible.</p>}</div>)}</div> : null}
        {props.includedSections.includes('Conclusions') && <div className="report-conclusion"><strong>Conclusion</strong><p>{props.reportAnalysis.conclusion}</p>{props.reportAnalysis.observations?.length ? <><strong>Points de vigilance</strong><ul>{props.reportAnalysis.observations.map(observation => <li key={observation}>{observation}</li>)}</ul></> : null}</div>}
        {props.includedSections.includes('Détail des enregistrements') && <ReportDataTable data={props.reportData}/>}
        <footer className="report-footer"><span>AGETIP — Document généré depuis la plateforme de gestion informatique et technique</span><span>Page 1 / 1</span></footer>
      </>}
    </section>
  </div>
}

function ReportDataTable({ data }: { data: Record<string, string>[] }) {
  if (!data.length) return <div className="empty-state">Aucun enregistrement sur cette période.</div>
  const keys = Object.keys(data[0])
  return <div className="report-table-wrap"><div className="report-section"><h3>Détail des enregistrements</h3></div><table className="report-table"><thead><tr>{keys.map(key => <th key={key}>{key}</th>)}</tr></thead><tbody>{data.slice(0, 15).map((record, row) => <tr key={row}>{keys.map(key => <td key={key}>{record[key]}</td>)}</tr>)}</tbody></table>{data.length > 15 && <p className="table-note">Aperçu limité aux 15 premières lignes. L’export contient les {data.length} enregistrements.</p>}</div>
}

function IncidentDrawer({ incident, devices, airConditioners, isExisting, setIncident, onClose, onSave, onDelete, onWord, onPrint }: {
  incident: Incident; devices: EditableRecord[]; airConditioners: EditableRecord[]; isExisting: boolean; setIncident: (value: Incident) => void; onClose: () => void; onSave: (event: FormEvent<HTMLFormElement>) => void
  onDelete: () => void; onWord: () => void; onPrint: () => void
}) {
  const update = <K extends keyof Incident>(key: K, value: Incident[K]) => setIncident({ ...incident, [key]: value })
  const input = (label: string, key: keyof Incident, type = 'text', required = false, listId?: string) => <label className="field-label">{label}{required && <b> *</b>}<input type={type} list={listId} required={required} value={String(incident[key] ?? '')} onChange={event => update(key, event.target.value as Incident[typeof key])}/></label>
  return <div className="drawer-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}><aside className="incident-drawer"><div className="drawer-heading"><div><h2>Incidents – {isExisting ? 'modification' : 'nouveau'}</h2><p>Fiche officielle (EN/145/02)</p></div><button className="icon-button" onClick={onClose} aria-label="Fermer"><X size={19}/></button></div>
    <div className="official-bar"><span>Fiche officielle (EN/145/02)</span><button className="button light small-button" type="button" onClick={onWord}><FileText size={14}/>Word</button><button className="button light small-button" type="button" onClick={onPrint}><Printer size={14}/>PDF</button></div>
    <form className="incident-form" onSubmit={onSave}><div className="official-sheet-form">
      <div className="official-sheet-header">
        <strong>Fiche d’enregistrement d’un incident</strong>
        <span>Remplissez les champs et les rectangles comme sur la fiche officielle</span>
      </div>
      <div className="field-grid official-fields">
        {input('Nom et Prénom de la personne qui a signalé l’incident', 'reporter', 'text', true, 'agetip-personnel-list')}
        {input('Date et heure de signalisation de l’incident', 'reportedAt', 'datetime-local', true)}
        {input('Numéro d’identification assigné à l’incident', 'id', 'text', true)}
        <label className="field-label">Niveau de classification de l’incident<b> *</b><select required value={incident.classification} onChange={event => update('classification', event.target.value as Incident['classification'])}><option>Mineur</option><option>Majeur</option><option>Critique</option></select></label>
        <label className="field-label">Type<b> *</b><select required value={incident.type} onChange={event => update('type', event.target.value)}>{incidentTypes.map(type => <option key={type}>{type}</option>)}</select></label>
        <label className="field-label">Équipement concerné<select value={incident.equipment} onChange={event => update('equipment', event.target.value)}><option value="">Non renseigné</option>{devices.map(device => <option key={device.reference}>{device.reference} — {device.designation}</option>)}{airConditioners.map(device => <option key={device.reference}>{device.reference} — {device.designation}</option>)}<option>Réseau — Siège</option><option>Messagerie AGETIP</option></select></label>
        <label className="field-label full-field official-rect-input">Descriptif de l’incident :<b> *</b><textarea rows={3} required value={incident.description} onChange={event => update('description', event.target.value)} placeholder="Décrivez précisément l’incident dans ce rectangle…"/></label>
        <label className="field-label full-field official-rect-input">Cause :<textarea rows={2} value={incident.cause} onChange={event => update('cause', event.target.value)} placeholder="Cause identifiée ou suspectée…"/></label>
        {input('Responsable de l’enregistrement', 'recordedBy', 'text', false, 'agetip-personnel-list')}
        {input('Responsable de la prise en charge', 'assignee', 'text', false, 'agetip-personnel-list')}
        {input('Date et heure de la prise en charge de l’incident', 'takenAt', 'datetime-local')}
        <label className="field-label full-field official-rect-input">Traitements appliqués pour la résolution de l’incident :<textarea rows={3} value={incident.treatments} onChange={event => update('treatments', event.target.value)} placeholder="Actions et traitements appliqués dans ce rectangle…"/></label>
        <label className="field-label full-field checkbox-field"><input type="checkbox" checked={incident.closed} onChange={event => update('closed', event.target.checked)}/>Clôture de la prise en charge de l’incident</label>
        {incident.closed && input('Date et heure de la clôture', 'closedAt', 'datetime-local')}
        <label className="field-label full-field official-rect-input">Observations :<textarea rows={3} value={incident.observations} onChange={event => update('observations', event.target.value)} placeholder="Observations complémentaires dans ce rectangle…"/></label>
      </div>
      <div className="signature-heading">Ont signé :</div>
      <div className="signature-grid"><div>Personne qui a déclaré l’incident<span>Signature</span></div><div>Responsable de l’enregistrement<span>Signature</span></div><div>Responsable de la prise en charge<span>Signature</span></div></div>
    </div>
    <div className="drawer-footer">{isExisting && <button type="button" className="button danger-outline" onClick={onDelete}>Supprimer</button>}<div/><button type="button" className="button light" onClick={onClose}>Annuler</button><button type="submit" className="button primary">Enregistrer</button></div></form>
  </aside></div>
}

function DocumentsPanel({
  files,
  busy,
  showNotice,
  isRemote,
  canManage,
  onUploadFiles,
  onDeleteFile,
}: {
  files: ReferenceDocument[]
  busy: boolean
  showNotice: (message: string) => void
  isRemote: boolean
  canManage: boolean
  onUploadFiles: (selected: File[]) => Promise<void>
  onDeleteFile: (file: ReferenceDocument) => Promise<void>
}) {
  const [dragActive, setDragActive] = useState(false)
  const [previewDoc, setPreviewDoc] = useState<ReferenceDocument | null>(null)

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (selected.length) void onUploadFiles(selected)
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    if (!canManage || busy) return
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length) void onUploadFiles(dropped)
  }

  async function openDocument(file: ReferenceDocument) {
    if (file.storageMode === 'storage') {
      try {
        const downloadUrl = await getReferenceDocumentUrl(file.path)
        window.open(downloadUrl, '_blank', 'noopener,noreferrer')
        return
      } catch (error) {
        console.warn('Lien Storage indisponible, ouverture de l’aperçu indexé.', error)
      }
    }
    if (file.inlineText) {
      setPreviewDoc(file)
      return
    }
    showNotice('Impossible d’ouvrir ce document.')
  }

  const indexedCount = files.filter(file => Boolean(file.inlineText || file.textPath)).length

  return <div className="documents-layout">
    <section className="panel document-panel">
      <div className="panel-heading">
        <div>
          <h2>Documents d’entraînement & base documentaire IA</h2>
          <p className="muted">Glissez-déposez vos procédures, manuels, fiches d’incidents ou fichiers Excel/Word/PDF pour alimenter l’assistant IA intégré.</p>
        </div>
        {canManage && <button className="button primary" disabled={busy} onClick={() => document.getElementById('document-upload')?.click()}><CloudUpload size={16}/>{busy ? 'Indexation…' : 'Ajouter des documents'}</button>}
        <input id="document-upload" type="file" className="visually-hidden" multiple accept=".pdf,.docx,.doc,.xlsx,.xls,.csv,.txt,.md,.markdown" onChange={handleInputChange}/>
      </div>

      <div
        className={`upload-drop ${dragActive ? 'is-dragging' : ''} ${busy ? 'is-busy' : ''}`}
        onDragEnter={event => { event.preventDefault(); if (canManage) setDragActive(true) }}
        onDragOver={event => { event.preventDefault(); if (canManage) setDragActive(true) }}
        onDragLeave={event => { if (event.currentTarget === event.target) setDragActive(false) }}
        onDrop={handleDrop}
      >
        <CloudUpload size={30}/>
        <strong>{dragActive ? 'Relâchez vos fichiers pour les indexer dans l’IA' : 'Glissez-déposez ici vos documents pour entraîner l’IA'}</strong>
        <span>PDF, Word (.docx, .doc), Excel (.xlsx, .xls, .csv), Markdown ou texte · max 20 Mo par fichier. Le texte (y compris les rectangles Word) est extrait automatiquement pour Ollama.</span>
        {canManage && <button className="button light" disabled={busy} onClick={() => document.getElementById('document-upload')?.click()}><Upload size={15}/>{busy ? 'Extraction en cours…' : 'Parcourir les fichiers'}</button>}
      </div>

      <div className="document-list">
        <div className="document-list-heading">
          <strong>{files.length ? 'Documents dans la base de connaissances IA' : 'Aucun document ajouté'}</strong>
          <span>{indexedCount}/{files.length} indexé(s) pour l’IA</span>
        </div>
        {files.map(file => {
          const isIndexed = Boolean(file.inlineText || file.textPath)
          return <div className="file-row" key={file.path}>
            <FileText size={18}/>
            <strong>{file.name}</strong>
            <span>{file.name.split('.').pop()?.toUpperCase() ?? 'FICHIER'}</span>
            <small>{isIndexed ? 'Prêt pour l’IA' : 'Non indexé'} · {(file.size / 1024).toFixed(0)} Ko</small>
            <button className="icon-button" onClick={() => { void openDocument(file) }} aria-label="Consulter le document"><BookOpenText size={15}/></button>
            {canManage && <button className="icon-button" onClick={() => { void onDeleteFile(file) }} aria-label="Supprimer"><X size={15}/></button>}
          </div>
        })}
      </div>
    </section>

    <aside className="panel integration-panel">
      <div className="assistant-logo"><Sparkles size={20}/></div>
      <h2>Entraînement & RAG local</h2>
      <p>Chaque document déposé est extrait et indexé (avec les rectangles des fiches Word et les feuilles Excel), puis combiné automatiquement avec les fiches d’incidents de l’année pour répondre dans l’Assistant IA.</p>
      <div className="integration-line"><span>Modèle</span><strong>Ollama local</strong></div>
      <div className="integration-line"><span>Stockage</span><strong>{isRemote ? 'Firebase (Firestore / Storage)' : 'Navigateur local'}</strong></div>
      <div className="integration-line"><span>Documents prêts IA</span><strong>{indexedCount} fichier(s)</strong></div>
      <div className="integration-line"><span>Formats</span><strong>PDF, Word, Excel, MD, TXT</strong></div>
      <p className="muted">Les nouveaux documents déposés sont immédiatement utilisables par l’Assistant IA sans redémarrer le serveur.</p>
    </aside>

    {previewDoc && (
      <div className="modal-overlay" onMouseDown={event => { if (event.target === event.currentTarget) setPreviewDoc(null) }}>
        <section className="profile-modal doc-preview-modal" role="dialog" aria-modal="true" aria-label={previewDoc.name}>
          <div className="profile-modal-heading">
            <div className="profile-modal-avatar"><FileText size={19}/></div>
            <div><h2>{previewDoc.name}</h2><p>Contenu indexé utilisé par l’Assistant IA</p></div>
            <button className="icon-button" onClick={() => setPreviewDoc(null)} aria-label="Fermer"><X size={18}/></button>
          </div>
          <pre className="doc-preview-body">{previewDoc.inlineText}</pre>
        </section>
      </div>
    )}
  </div>
}

function formatFirebaseAuthError(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Adresse e-mail ou mot de passe incorrect.'
    case 'auth/email-already-in-use':
      return 'Cette adresse e-mail est déjà utilisée par un compte existant.'
    case 'auth/invalid-email':
      return 'Adresse e-mail invalide.'
    case 'auth/weak-password':
      return 'Le mot de passe est trop faible (8 caractères minimum recommandés).'
    case 'auth/too-many-requests':
      return 'Trop de tentatives. Patientez quelques minutes avant de réessayer.'
    case 'auth/expired-action-code':
    case 'auth/invalid-action-code':
      return 'Le lien de récupération est invalide ou a expiré. Demandez un nouveau lien.'
    case 'auth/user-disabled':
      return 'Ce compte a été désactivé par un administrateur.'
    default:
      return error instanceof Error ? error.message : 'Échec de l’authentification.'
  }
}

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [authLoading, setAuthLoading] = useState(Boolean(auth))
  const [resetCode, setResetCode] = useState<string | null>(null)
  const [recoveryError, setRecoveryError] = useState('')

  useEffect(() => {
    if (!auth) return
    let active = true
    const url = new URL(window.location.href)
    const actionMode = url.searchParams.get('mode')
    const oobCode = url.searchParams.get('oobCode')

    if (actionMode === 'resetPassword' && oobCode) {
      void verifyPasswordResetCode(auth, oobCode)
        .then(() => {
          if (active) setResetCode(oobCode)
        })
        .catch(error => {
          console.error('Impossible de valider le lien de récupération.', error)
          if (active) setRecoveryError('Le lien de récupération est invalide ou a expiré. Demandez un nouveau lien.')
        })
    }

    const unsubscribe = onAuthStateChanged(auth, nextUser => {
      if (!active) return
      setUser(nextUser)
      setAuthLoading(false)
    })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  if (!auth) return <Workspace user={null}/>
  if (authLoading) return <main className="auth-page"><section className="auth-card"><strong>AGETIP</strong><p>Vérification de la session sécurisée…</p></section></main>
  if (resetCode) {
    return <AuthPage
      mode="update-password"
      resetCode={resetCode}
      recoveryError={recoveryError}
      onPasswordUpdated={() => {
        setResetCode(null)
        window.history.replaceState({}, document.title, window.location.pathname)
      }}
    />
  }
  if (!user) return <AuthPage recoveryError={recoveryError}/>
  return <Workspace user={user}/>
}

function AuthPage({ mode: initialMode = 'sign-in', resetCode, recoveryError = '', onPasswordUpdated }: {
  mode?: 'sign-in' | 'update-password'
  resetCode?: string
  recoveryError?: string
  onPasswordUpdated?: () => void
}) {
  const [mode, setMode] = useState<'sign-in' | 'sign-up' | 'forgot-password' | 'update-password'>(initialMode)
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordConfirmation, setPasswordConfirmation] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showPasswordConfirmation, setShowPasswordConfirmation] = useState(false)
  const [rememberMe, setRememberMe] = useState(() => localStorage.getItem('agetip_remember_session') === 'true')
  const [confirmationEmail, setConfirmationEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState(recoveryError)
  const [submitting, setSubmitting] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!auth) return
    setError('')
    setMessage('')
    if (mode === 'update-password' && password !== passwordConfirmation) {
      setError('Les deux mots de passe ne correspondent pas.')
      return
    }
    setSubmitting(true)
    try {
      if (mode === 'sign-up') {
        localStorage.setItem('agetip_remember_session', rememberMe ? 'true' : 'false')
        await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence)
        const trimmedName = displayName.trim()
        const credential = await createUserWithEmailAndPassword(auth, email.trim(), password)
        if (trimmedName) {
          await updateProfile(credential.user, { displayName: trimmedName })
        }
        await ensureUserProfile(credential.user, trimmedName)
        await sendEmailVerification(credential.user, { url: window.location.origin }).catch(verifyError => {
          console.warn('L’e-mail de vérification n’a pas pu être envoyé.', verifyError)
        })
        setConfirmationEmail(email.trim().toLocaleLowerCase('fr-FR'))
        setMessage('Compte créé. Un lien de vérification a été envoyé ; votre rôle initial est « Lecture seule » jusqu’à validation par un administrateur.')
      } else if (mode === 'forgot-password') {
        const normalizedEmail = email.trim().toLocaleLowerCase('fr-FR')
        if (normalizedEmail === ADMIN_EMAIL) {
          await sendPasswordResetEmail(auth, normalizedEmail, {
            url: window.location.origin,
          })
          setMessage('Si cette adresse est associée à un compte, un lien de récupération sécurisé lui sera envoyé.')
        } else {
          if (!normalizedEmail.endsWith('@agetip.sn')) {
            setError('Utilisez votre adresse e-mail professionnelle AGETIP.')
            return
          }
          await submitPasswordResetRequest(normalizedEmail)
          setMessage('Votre demande a été transmise à l’administratrice. Le lien sera envoyé après son approbation.')
        }
      } else if (mode === 'update-password') {
        if (!resetCode) throw new Error('Le lien de récupération a expiré. Demandez un nouveau lien.')
        await confirmPasswordReset(auth, resetCode, password)
        if (auth.currentUser) await signOut(auth)
        onPasswordUpdated?.()
      } else {
        localStorage.setItem('agetip_remember_session', rememberMe ? 'true' : 'false')
        await setPersistence(auth, rememberMe ? browserLocalPersistence : browserSessionPersistence)
        await signInWithEmailAndPassword(auth, email.trim(), password)
      }
    } catch (submitError) {
      console.error('Échec de l’authentification Firebase.', submitError)
      setError(formatFirebaseAuthError(submitError))
    } finally {
      setSubmitting(false)
    }
  }

  async function resendConfirmation() {
    if (!auth?.currentUser || !confirmationEmail || submitting) return
    setError('')
    setMessage('')
    setSubmitting(true)
    try {
      await sendEmailVerification(auth.currentUser, { url: window.location.origin })
      setMessage('Demande de renvoi traitée. Vérifiez votre boîte de réception et vos courriers indésirables.')
    } catch (resendError) {
      console.error('Échec du renvoi de l’e-mail de confirmation Firebase.', resendError)
      setError(formatFirebaseAuthError(resendError))
    } finally {
      setSubmitting(false)
    }
  }

  const title = mode === 'sign-in' ? 'Connexion sécurisée'
    : mode === 'sign-up' ? 'Créer un compte'
    : mode === 'forgot-password' ? 'Mot de passe oublié'
    : 'Choisir un nouveau mot de passe'

  return <main className="auth-page">
    <div className="auth-layout">
      <aside className="auth-showcase">
        <div className="auth-showcase-brand"><div className="auth-showcase-logo"><img src="/assets/logo-agetip.png" alt=""/></div><span>AGETIP<span>INFORMATIQUE & TECHNIQUE</span></span></div>
        <div className="auth-showcase-copy"><span className="auth-eyebrow"><i/>ESPACE DE GESTION</span><h2>Les opérations AGETIP,<br/><em>en toute simplicité.</em></h2><p>Un espace centralisé pour suivre les incidents, les équipements, les stocks et les maintenances.</p><div className="auth-showcase-points"><span><ShieldCheck size={16}/>Accès sécurisé</span><span><Boxes size={16}/>Suivi opérationnel</span></div></div>
        <div className="auth-showcase-footer"><span>AGENCE D’EXÉCUTION DES TRAVAUX D’INTÉRÊT PUBLIC</span><span>© AGETIP · INFORMATIQUE & TECHNIQUE</span></div>
      </aside>
      <section className="auth-card">
        <div className="auth-brand"><img src="/assets/logo-agetip.png" alt="Logo AGETIP"/><div><strong>Bienvenue</strong><span>Connectez-vous à votre espace</span></div></div>
        <div className="auth-card-heading"><span className="auth-card-kicker">{mode === 'sign-in' ? 'VOTRE ESPACE AGETIP' : 'ACCÈS AU COMPTE'}</span><h1>{title}</h1><p>{mode === 'forgot-password'
          ? 'Saisissez votre adresse e-mail professionnelle pour continuer.'
          : mode === 'update-password'
            ? 'Définissez un nouveau mot de passe pour votre compte AGETIP.'
            : mode === 'sign-up'
              ? 'Créez un accès à la plateforme de gestion.'
              : 'Renseignez vos identifiants pour accéder au tableau de bord.'}</p></div>
        <form className="auth-form" onSubmit={submit}>
          {mode === 'sign-up' && <label className="field-label">Nom et prénom<input autoComplete="name" required maxLength={80} value={displayName} onChange={event => setDisplayName(event.target.value)}/></label>}
          {mode !== 'update-password' && <label className="field-label">Adresse e-mail<input type="email" autoComplete="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="nom@agetip.sn"/></label>}
          {mode !== 'forgot-password' && <label className="field-label">{mode === 'update-password' ? 'Nouveau mot de passe' : 'Mot de passe'}<span className="password-input"><input type={showPassword ? 'text' : 'password'} autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'} required minLength={8} value={password} onChange={event => setPassword(event.target.value)} placeholder="8 caractères minimum"/><button type="button" className="password-toggle" onClick={() => setShowPassword(value => !value)} aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} aria-pressed={showPassword}>{showPassword ? <EyeOff size={17}/> : <Eye size={17}/>}</button></span></label>}
          {mode === 'sign-in' && <div className="auth-forgot-row"><label className="remember-me"><input type="checkbox" checked={rememberMe} onChange={event => setRememberMe(event.target.checked)}/><span>Se souvenir de moi</span></label><button type="button" onClick={() => { setMode('forgot-password'); setError(''); setMessage('') }}>Mot de passe oublié ?</button></div>}
          {mode === 'update-password' && <label className="field-label">Confirmer le nouveau mot de passe<span className="password-input"><input type={showPasswordConfirmation ? 'text' : 'password'} autoComplete="new-password" required minLength={8} value={passwordConfirmation} onChange={event => setPasswordConfirmation(event.target.value)} placeholder="Confirmer le mot de passe"/><button type="button" className="password-toggle" onClick={() => setShowPasswordConfirmation(value => !value)} aria-label={showPasswordConfirmation ? 'Masquer la confirmation du mot de passe' : 'Afficher la confirmation du mot de passe'} aria-pressed={showPasswordConfirmation}>{showPasswordConfirmation ? <EyeOff size={17}/> : <Eye size={17}/>}</button></span></label>}
          {error && <p className="auth-error" role="alert">{error}</p>}
          {message && <p className="auth-message" role="status">{message}</p>}
          {confirmationEmail && mode === 'sign-up' && <button className="auth-resend-link" type="button" onClick={() => { void resendConfirmation() }} disabled={submitting}>{submitting ? 'Envoi en cours…' : 'Renvoyer l’e-mail de confirmation'}</button>}
          <button className="button primary full-button" type="submit" disabled={submitting}>{submitting ? 'Patientez…'
            : mode === 'sign-in' ? 'Se connecter'
            : mode === 'sign-up' ? 'Créer mon compte'
            : mode === 'forgot-password' ? 'Continuer'
            : 'Enregistrer le nouveau mot de passe'}</button>
        </form>
        {mode !== 'update-password' && <div className="auth-bottom-link">{mode === 'sign-up' ? 'Vous avez déjà un compte ?' : mode === 'forgot-password' ? 'Vous avez retrouvé votre mot de passe ?' : 'Vous n’avez pas encore de compte ?'}<button onClick={() => { setMode(mode === 'sign-up' || mode === 'forgot-password' ? 'sign-in' : 'sign-up'); setError(''); setMessage('') }}>{mode === 'sign-up' || mode === 'forgot-password' ? 'Se connecter' : 'Créer un compte'}</button></div>}
        {mode === 'forgot-password' && <div className="auth-recovery-note"><ShieldCheck size={15}/><span>Les demandes AGETIP sont soumises à l’approbation de l’administratrice. La récupération de l’administratrice passe par son e-mail de confiance.</span></div>}
        {(mode === 'sign-in' || mode === 'sign-up') && <div className="auth-security-note"><ShieldCheck size={15}/><span>Connexion protégée · Les nouveaux comptes sont validés par un administrateur.</span></div>}
      </section>
    </div>
  </main>
}

export default App
