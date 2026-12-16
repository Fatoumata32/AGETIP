import type { User } from 'firebase/auth'
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentReference,
  type Unsubscribe,
} from 'firebase/firestore'
import { deleteObject, getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { db, storage } from './firebase'
import { modules, type Incident, type ModuleName } from '../types'

export type EditableRecord = { reference: string; designation: string } & Record<string, string>
export type OperationalData = Record<ModuleName, EditableRecord[]>

export type UserRole = 'admin' | 'technician' | 'finance' | 'reader'

export type UserProfileRecord = {
  id: string
  display_name: string
  email: string
  role: UserRole
  created_at: string
}

export type PasswordResetRequestRecord = {
  id: string
  email: string
  requested_at: string
  status: 'pending' | 'approved' | 'rejected'
  reviewed_at: string | null
  reviewed_by: string | null
}

type StoredRecordType = 'incident' | 'operational' | 'toner_movement' | 'personnel' | 'document'

type StoredRecord = {
  record_type: StoredRecordType
  record_key: string
  payload: Record<string, unknown>
  created_by?: string
  updated_at?: string
}

export type PersonnelRecord = {
  id: string
  name: string
  email: string
  position: string
  department: string
}

export type UserRecordType = 'notification_preferences' | 'report_history' | 'assistant_chat'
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

export type WorkspaceData = {
  incidents: Incident[]
  operationalRecords: OperationalData
  tonerMovements: EditableRecord[]
}

export const ADMIN_EMAIL = 'fatoumata@agetip.sn'

export const emptyOperationalData = (): OperationalData => ({
  'Factures SONATEL': [],
  Incidents: [],
  'Cartouches (stock)': [],
  'Parc informatique': [],
  Climatisation: [],
  Maintenances: [],
})

function requireDb() {
  if (!db) throw new Error('Firebase Firestore n’est pas configuré.')
  return db
}

function requireStorage() {
  if (!storage) throw new Error('Firebase Storage n’est pas configuré.')
  return storage
}

function appRecordDocId(type: StoredRecordType, key: string) {
  return `${type}__${encodeURIComponent(key)}`
}

function toEditableRecord(value: unknown): EditableRecord | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (typeof record.reference !== 'string' || typeof record.designation !== 'string') return null
  return Object.fromEntries(
    Object.entries(record).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  ) as EditableRecord
}

type BatchOp =
  | { kind: 'set'; ref: DocumentReference; data: Record<string, unknown> }
  | { kind: 'delete'; ref: DocumentReference }

async function commitBatchedOperations(operations: BatchOp[]) {
  if (!operations.length) return
  const firestore = requireDb()
  const chunkSize = 400
  for (let index = 0; index < operations.length; index += chunkSize) {
    const batch = writeBatch(firestore)
    for (const op of operations.slice(index, index + chunkSize)) {
      if (op.kind === 'set') batch.set(op.ref, op.data)
      else batch.delete(op.ref)
    }
    await batch.commit()
  }
}

export async function loadUserProfile(userId: string): Promise<UserProfileRecord | null> {
  const firestore = requireDb()
  const snapshot = await getDoc(doc(firestore, 'user_profiles', userId))
  if (!snapshot.exists()) return null
  const data = snapshot.data() as Partial<UserProfileRecord>
  const role: UserRole = data.role === 'admin' || data.role === 'technician' || data.role === 'finance' || data.role === 'reader'
    ? data.role
    : 'reader'
  return {
    id: snapshot.id,
    display_name: typeof data.display_name === 'string' ? data.display_name : '',
    email: typeof data.email === 'string' ? data.email : '',
    role,
    created_at: typeof data.created_at === 'string' ? data.created_at : new Date().toISOString(),
  }
}

export async function ensureUserProfile(user: User, preferredName?: string): Promise<UserProfileRecord> {
  const existing = await loadUserProfile(user.uid)
  if (existing) return existing

  const firestore = requireDb()
  const normalizedEmail = (user.email ?? '').trim().toLowerCase()
  const profile: UserProfileRecord = {
    id: user.uid,
    display_name: (preferredName ?? user.displayName ?? '').trim(),
    email: normalizedEmail,
    role: normalizedEmail === ADMIN_EMAIL ? 'admin' : 'reader',
    created_at: new Date().toISOString(),
  }
  await setDoc(doc(firestore, 'user_profiles', user.uid), profile)
  return profile
}

export async function updateUserProfileName(userId: string, displayName: string): Promise<void> {
  const firestore = requireDb()
  await updateDoc(doc(firestore, 'user_profiles', userId), {
    display_name: displayName.trim(),
  })
}

export async function loadAllUserProfiles(): Promise<UserProfileRecord[]> {
  const firestore = requireDb()
  const snapshot = await getDocs(collection(firestore, 'user_profiles'))
  return snapshot.docs
    .map(item => {
      const data = item.data() as Partial<UserProfileRecord>
      const role: UserRole = data.role === 'admin' || data.role === 'technician' || data.role === 'finance' || data.role === 'reader'
        ? data.role
        : 'reader'
      return {
        id: item.id,
        display_name: typeof data.display_name === 'string' ? data.display_name : '',
        email: typeof data.email === 'string' ? data.email : '',
        role,
        created_at: typeof data.created_at === 'string' ? data.created_at : '',
      }
    })
    .sort((left, right) => (left.display_name || left.email).localeCompare(right.display_name || right.email, 'fr', { sensitivity: 'base' }))
}

export async function updateUserProfileRole(userId: string, role: UserRole): Promise<void> {
  const firestore = requireDb()
  await updateDoc(doc(firestore, 'user_profiles', userId), { role })
}

function parseWorkspaceRows(rows: StoredRecord[]): WorkspaceData {
  const sorted = [...rows].sort((left, right) => (right.updated_at ?? '').localeCompare(left.updated_at ?? ''))
  const incidents: Incident[] = []
  const operationalRecords = emptyOperationalData()
  const tonerMovements: EditableRecord[] = []

  for (const row of sorted) {
    if (row.record_type === 'incident') {
      incidents.push(row.payload as unknown as Incident)
    } else if (row.record_type === 'toner_movement') {
      const record = toEditableRecord(row.payload)
      if (record) tonerMovements.push(record)
    } else if (row.record_type === 'operational') {
      const module = row.payload.module
      const record = toEditableRecord(row.payload.record)
      if (typeof module === 'string' && module in operationalRecords && record) {
        operationalRecords[module as ModuleName].push(record)
      }
    }
  }

  return { incidents, operationalRecords, tonerMovements }
}

export async function loadWorkspaceData(): Promise<WorkspaceData> {
  const firestore = requireDb()
  const snapshot = await getDocs(
    query(
      collection(firestore, 'app_records'),
      where('record_type', 'in', ['incident', 'operational', 'toner_movement']),
    ),
  )

  return parseWorkspaceRows(snapshot.docs.map(item => item.data() as StoredRecord))
}

export function subscribeWorkspaceData(
  onData: (data: WorkspaceData) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const firestore = requireDb()
  return onSnapshot(
    query(
      collection(firestore, 'app_records'),
      where('record_type', 'in', ['incident', 'operational', 'toner_movement']),
    ),
    snapshot => {
      onData(parseWorkspaceRows(snapshot.docs.map(item => item.data() as StoredRecord)))
    },
    error => {
      onError(error)
    },
  )
}

export function subscribePersonnel(
  onData: (records: PersonnelRecord[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const firestore = requireDb()
  return onSnapshot(
    query(collection(firestore, 'app_records'), where('record_type', '==', 'personnel')),
    snapshot => {
      const records: PersonnelRecord[] = []
      for (const item of snapshot.docs) {
        const payload = (item.data() as StoredRecord).payload as Partial<PersonnelRecord>
        if (
          typeof payload?.id === 'string' &&
          typeof payload.name === 'string' &&
          typeof payload.email === 'string' &&
          typeof payload.position === 'string' &&
          typeof payload.department === 'string'
        ) {
          records.push(payload as PersonnelRecord)
        }
      }
      onData(records)
    },
    error => {
      onError(error)
    },
  )
}

async function replaceRecords(
  type: Extract<StoredRecordType, 'incident' | 'toner_movement'>,
  records: Array<{ key: string; payload: Record<string, unknown> }>,
) {
  const firestore = requireDb()
  const snapshot = await getDocs(
    query(collection(firestore, 'app_records'), where('record_type', '==', type)),
  )

  const now = new Date().toISOString()
  const keepIds = new Set<string>()
  const operations: BatchOp[] = []

  for (const record of records) {
    const id = appRecordDocId(type, record.key)
    keepIds.add(id)
    operations.push({
      kind: 'set',
      ref: doc(firestore, 'app_records', id),
      data: {
        record_type: type,
        record_key: record.key,
        payload: record.payload,
        updated_at: now,
      },
    })
  }

  for (const existing of snapshot.docs) {
    if (!keepIds.has(existing.id)) {
      operations.push({ kind: 'delete', ref: existing.ref })
    }
  }

  await commitBatchedOperations(operations)
}

export function saveIncidents(records: Incident[]) {
  return replaceRecords('incident', records.map(record => ({
    key: record.id,
    payload: record as unknown as Record<string, unknown>,
  })))
}

export async function saveOperationalModule(module: ModuleName, records: EditableRecord[]) {
  const firestore = requireDb()
  const snapshot = await getDocs(
    query(collection(firestore, 'app_records'), where('record_type', '==', 'operational')),
  )

  const now = new Date().toISOString()
  const keepIds = new Set<string>()
  const operations: BatchOp[] = []

  for (const record of records) {
    const key = `${module}:${record.reference}`
    const id = appRecordDocId('operational', key)
    keepIds.add(id)
    operations.push({
      kind: 'set',
      ref: doc(firestore, 'app_records', id),
      data: {
        record_type: 'operational',
        record_key: key,
        payload: { module, record },
        updated_at: now,
      },
    })
  }

  for (const existing of snapshot.docs) {
    const data = existing.data() as StoredRecord
    if (data.payload?.module === module && !keepIds.has(existing.id)) {
      operations.push({ kind: 'delete', ref: existing.ref })
    }
  }

  await commitBatchedOperations(operations)
}

export function saveTonerMovements(records: EditableRecord[]) {
  return replaceRecords('toner_movement', records.map(record => ({
    key: record.reference,
    payload: record,
  })))
}

export async function loadPersonnel(): Promise<PersonnelRecord[]> {
  const firestore = requireDb()
  const snapshot = await getDocs(
    query(collection(firestore, 'app_records'), where('record_type', '==', 'personnel')),
  )

  return snapshot.docs.map(item => {
    const payload = (item.data() as StoredRecord).payload as Partial<PersonnelRecord>
    if (
      typeof payload?.id !== 'string' ||
      typeof payload.name !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.position !== 'string' ||
      typeof payload.department !== 'string'
    ) {
      throw new Error('Une fiche du personnel enregistrée dans Firebase est invalide.')
    }
    return payload as PersonnelRecord
  })
}

export async function savePersonnelRecord(record: PersonnelRecord) {
  const firestore = requireDb()
  await setDoc(doc(firestore, 'app_records', appRecordDocId('personnel', record.id)), {
    record_type: 'personnel',
    record_key: record.id,
    payload: record,
    updated_at: new Date().toISOString(),
  })
}

export async function deletePersonnelRecord(id: string) {
  const firestore = requireDb()
  await deleteDoc(doc(firestore, 'app_records', appRecordDocId('personnel', id)))
}

export async function loadUserRecord<T>(type: UserRecordType, userId: string): Promise<T | null> {
  const firestore = requireDb()
  const snapshot = await getDoc(doc(firestore, 'user_records', userId, 'data', type))
  if (!snapshot.exists()) return null
  const data = snapshot.data() as { payload?: T }
  return data.payload ?? null
}

export async function saveUserRecord(
  type: UserRecordType,
  userId: string,
  payload: Record<string, unknown>,
) {
  const firestore = requireDb()
  await setDoc(doc(firestore, 'user_records', userId, 'data', type), {
    record_type: type,
    created_by: userId,
    payload,
    updated_at: new Date().toISOString(),
  })
}

export async function loadReferenceDocuments(): Promise<ReferenceDocument[]> {
  const firestore = requireDb()
  const snapshot = await getDocs(
    query(collection(firestore, 'app_records'), where('record_type', '==', 'document')),
  )

  return snapshot.docs
    .map(item => item.data() as StoredRecord)
    .sort((left, right) => (right.updated_at ?? '').localeCompare(left.updated_at ?? ''))
    .map(row => row.payload as unknown as ReferenceDocument)
    .filter(document => typeof document?.path === 'string' && typeof document.name === 'string')
}

export async function uploadReferenceDocument(file: File, userId: string, extractedText?: string): Promise<ReferenceDocument> {
  if (file.size > 20 * 1024 * 1024) throw new Error('Chaque document doit faire 20 Mo ou moins.')
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_')
  const extension = file.name.split('.').pop()?.toLocaleLowerCase('fr-FR')
  const contentType = file.type || ({
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    xls: 'application/vnd.ms-excel',
    csv: 'text/csv',
    md: 'text/markdown',
    markdown: 'text/markdown',
    txt: 'text/plain',
  }[extension ?? ''] ?? 'application/octet-stream')
  const path = `agetip-documents/${userId}/${crypto.randomUUID()}-${safeName}`
  const firestore = requireDb()
  const uploadedAt = new Date().toISOString()

  let storedInBucket = false
  let textPath: string | undefined

  if (storage) {
    try {
      const fileRef = ref(storage, path)
      await uploadBytes(fileRef, file, { contentType })
      storedInBucket = true
      if (extractedText) {
        const candidateTextPath = `${path}.txt`
        try {
          await uploadBytes(ref(storage, candidateTextPath), new Blob([extractedText], { type: 'text/plain' }), { contentType: 'text/plain' })
          textPath = candidateTextPath
        } catch (textUploadError) {
          console.warn('Index texte enregistré directement dans Firestore.', textUploadError)
        }
      }
    } catch (storageError) {
      if (!extractedText) {
        throw new Error('Firebase Storage n’est pas encore activé et aucun texte n’a pu être extrait de ce fichier.')
      }
      console.warn('Firebase Storage indisponible — enregistrement de l’index texte directement dans Firestore.', storageError)
    }
  } else if (!extractedText) {
    throw new Error('Aucun texte exploitable n’a pu être extrait de ce fichier.')
  }

  const inlineText = extractedText ? extractedText.slice(0, 100_000) : undefined
  const metadata: ReferenceDocument = {
    name: file.name,
    size: file.size,
    type: contentType,
    path,
    ...(textPath ? { textPath } : {}),
    ...(inlineText ? { inlineText } : {}),
    storageMode: storedInBucket ? 'storage' : 'firestore',
    uploadedAt,
  }

  try {
    await setDoc(doc(firestore, 'app_records', appRecordDocId('document', path)), {
      record_type: 'document',
      record_key: path,
      payload: metadata,
      created_by: userId,
      updated_at: uploadedAt,
    })
  } catch (metadataError) {
    if (storedInBucket && storage) {
      const cleanupTargets = textPath ? [ref(storage, path), ref(storage, textPath)] : [ref(storage, path)]
      await Promise.all(
        cleanupTargets.map(target =>
          deleteObject(target).catch(cleanupError => {
            console.error('Le fichier chargé sans métadonnées n’a pas pu être supprimé.', cleanupError)
          }),
        ),
      )
    }
    throw metadataError
  }

  return metadata
}

export async function getReferenceDocumentUrl(path: string): Promise<string> {
  const firebaseStorage = requireStorage()
  return getDownloadURL(ref(firebaseStorage, path))
}

async function deleteStorageObjectIfPresent(path: string) {
  if (!storage) return
  try {
    await deleteObject(ref(storage, path))
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
    if (code !== 'storage/object-not-found' && code !== 'storage/bucket-not-found' && code !== 'storage/unknown') throw error
  }
}

export async function deleteReferenceDocument(document: ReferenceDocument) {
  const firestore = requireDb()
  if (document.storageMode !== 'firestore' && storage) {
    await deleteStorageObjectIfPresent(document.path).catch(error => {
      console.warn('Nettoyage Storage ignoré lors de la suppression.', error)
    })
    if (document.textPath) {
      await deleteStorageObjectIfPresent(document.textPath).catch(error => {
        console.warn('Nettoyage Storage texte ignoré lors de la suppression.', error)
      })
    }
  }
  await deleteDoc(doc(firestore, 'app_records', appRecordDocId('document', document.path)))
}

export async function findDocumentContext(documents: ReferenceDocument[], question: string) {
  const terms = [...new Set(question.toLocaleLowerCase('fr-FR').match(/[\p{L}\p{N}]{3,}/gu) ?? [])]
  if (!terms.length) return { context: '', sources: [] as string[] }

  const readableDocs = documents.filter(document => Boolean(document.inlineText || (document.textPath && storage)))
  const extracts = await Promise.all(readableDocs.map(async document => {
    try {
      let text = document.inlineText ?? ''
      if (!text && document.textPath && storage) {
        const downloadUrl = await getDownloadURL(ref(storage, document.textPath))
        const response = await fetch(downloadUrl)
        if (!response.ok) return []
        text = await response.text()
      }
      if (!text) return []
      const paragraphs = text.split(/\n\s*\n/)
        .flatMap(block => block.length <= 900 ? [block] : block.match(/[\s\S]{1,900}(?:\s|$)/g) ?? [])
      return paragraphs.map(paragraph => ({
        name: document.name,
        paragraph: paragraph.trim(),
        score: terms.reduce((score, term) => score + (paragraph.toLocaleLowerCase('fr-FR').includes(term) ? 1 : 0), 0),
      }))
    } catch (error) {
      console.warn(`Lecture ignorée pour ${document.name}.`, error)
      return []
    }
  }))

  const ranked = extracts.flat()
    .filter(extract => extract.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 6)

  return {
    context: ranked.map((extract, index) => `[${index + 1}] ${extract.name}\n${extract.paragraph}`).join('\n\n'),
    sources: [...new Set(ranked.map(extract => extract.name))],
  }
}

export function subscribePendingPasswordResetRequests(
  onData: (requests: PasswordResetRequestRecord[]) => void,
  onError: (error: Error) => void,
): Unsubscribe {
  const firestore = requireDb()
  return onSnapshot(
    query(collection(firestore, 'password_reset_requests'), where('status', '==', 'pending')),
    snapshot => {
      const loaded = snapshot.docs
        .map(item => {
          const data = item.data() as Omit<PasswordResetRequestRecord, 'id'>
          return {
            id: item.id,
            email: data.email,
            requested_at: data.requested_at,
            status: data.status,
            reviewed_at: data.reviewed_at ?? null,
            reviewed_by: data.reviewed_by ?? null,
          }
        })
        .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
      onData(loaded)
    },
    error => onError(error),
  )
}

export async function submitPasswordResetRequest(email: string): Promise<void> {
  const firestore = requireDb()
  const normalizedEmail = email.trim().toLowerCase()
  await addDoc(collection(firestore, 'password_reset_requests'), {
    email: normalizedEmail,
    requested_at: new Date().toISOString(),
    status: 'pending',
    reviewed_at: null,
    reviewed_by: null,
  })
}

export async function loadPendingPasswordResetRequests(): Promise<PasswordResetRequestRecord[]> {
  const firestore = requireDb()
  const snapshot = await getDocs(
    query(collection(firestore, 'password_reset_requests'), where('status', '==', 'pending')),
  )

  return snapshot.docs
    .map(item => {
      const data = item.data() as Omit<PasswordResetRequestRecord, 'id'>
      return {
        id: item.id,
        email: data.email,
        requested_at: data.requested_at,
        status: data.status,
        reviewed_at: data.reviewed_at ?? null,
        reviewed_by: data.reviewed_by ?? null,
      }
    })
    .sort((left, right) => left.requested_at.localeCompare(right.requested_at))
}

export async function reviewPasswordResetRequest(
  id: string,
  approved: boolean,
  reviewerUid: string,
): Promise<void> {
  const firestore = requireDb()
  await updateDoc(doc(firestore, 'password_reset_requests', id), {
    status: approved ? 'approved' : 'rejected',
    reviewed_at: new Date().toISOString(),
    reviewed_by: reviewerUid,
  })
}

function readLocalArray(key: string): unknown[] {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as unknown
    return Array.isArray(value) ? value : []
  } catch (error) {
    console.error(`Données locales illisibles (${key}).`, error)
    return []
  }
}

function toIncident(value: unknown): Incident | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  const stringFields: Array<keyof Omit<Incident, 'closed'>> = [
    'id', 'reportedAt', 'reporter', 'classification', 'type', 'equipment', 'description',
    'cause', 'recordedBy', 'assignee', 'takenAt', 'treatments', 'closedAt', 'observations',
  ]
  if (!stringFields.every(field => typeof record[field] === 'string')) return null
  if (typeof record.closed !== 'boolean') return null
  if (!['Critique', 'Majeur', 'Mineur'].includes(String(record.classification))) return null
  return value as Incident
}

export async function importLocalWorkspaceData(userId: string) {
  const firestore = requireDb()
  const toImport: Array<{ record_type: Extract<StoredRecordType, 'incident' | 'operational' | 'toner_movement'>; record_key: string; payload: Record<string, unknown> }> = []

  for (const value of readLocalArray('agetip-incidents')) {
    const incident = toIncident(value)
    if (incident) {
      toImport.push({
        record_type: 'incident',
        record_key: incident.id,
        payload: incident as unknown as Record<string, unknown>,
      })
    }
  }

  try {
    const localOperational = JSON.parse(localStorage.getItem('agetip-operational-records') ?? '{}') as Partial<OperationalData>
    for (const [module, records] of Object.entries(localOperational)) {
      if (!modules.includes(module as ModuleName) || !Array.isArray(records)) continue
      for (const record of records) {
        const valid = toEditableRecord(record)
        if (!valid) continue
        toImport.push({
          record_type: 'operational',
          record_key: `${module}:${valid.reference}`,
          payload: { module, record: valid },
        })
      }
    }
  } catch (error) {
    console.error('Les enregistrements opérationnels locaux ne sont pas lisibles.', error)
  }

  for (const record of readLocalArray('agetip-toner-movements')) {
    const valid = toEditableRecord(record)
    if (valid) toImport.push({ record_type: 'toner_movement', record_key: valid.reference, payload: valid })
  }

  const existingSnapshot = await getDocs(
    query(
      collection(firestore, 'app_records'),
      where('record_type', 'in', ['incident', 'operational', 'toner_movement']),
    ),
  )
  const existingIds = new Set(existingSnapshot.docs.map(item => item.id))

  const uniqueRecords = [...new Map(toImport.map(record => [appRecordDocId(record.record_type, record.record_key), record])).entries()]
  const missingRows = uniqueRecords.filter(([id]) => !existingIds.has(id))
  const now = new Date().toISOString()

  if (missingRows.length) {
    await commitBatchedOperations(
      missingRows.map(([id, record]) => ({
        kind: 'set',
        ref: doc(firestore, 'app_records', id),
        data: {
          ...record,
          created_by: userId,
          updated_at: now,
        },
      })),
    )
  }

  const preferences = readLocalArray('agetip-seen-notifications')
  const reportHistory = readLocalArray('agetip-report-history')
  const assistantMessages = readLocalArray('agetip-assistant-chat')
  let personalRecordsImported = 0
  for (const [type, payload] of [
    ['notification_preferences', { seen: preferences }],
    ['report_history', { entries: reportHistory }],
    ['assistant_chat', { messages: assistantMessages }],
  ] as const) {
    const hasLocalData = type === 'notification_preferences'
      ? preferences.length > 0
      : type === 'report_history'
        ? reportHistory.length > 0
        : assistantMessages.length > 0
    if (!hasLocalData) continue
    const userDocRef = doc(firestore, 'user_records', userId, 'data', type)
    const existingUserDoc = await getDoc(userDocRef)
    if (existingUserDoc.exists()) continue

    await setDoc(userDocRef, {
      record_type: type,
      created_by: userId,
      payload,
      updated_at: now,
    })
    personalRecordsImported += 1
  }

  return {
    imported: missingRows.length,
    skipped: uniqueRecords.length - missingRows.length,
    personalRecordsImported,
  }
}
