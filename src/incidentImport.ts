import JSZip from 'jszip'
import { extractOfficeText } from './invoiceImport'
import { incidentTypes, type Incident } from './types'

export type IncidentImportCandidate = {
  key: string
  incident: Incident
  sourceFile: string
  sourceSheet?: string
  replaceExisting: boolean
}

export type IncidentImportResult = {
  candidates: Omit<IncidentImportCandidate, 'key' | 'replaceExisting'>[]
  warnings: string[]
}

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-FR')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function compactNormalize(value: string) {
  return normalize(value).replace(/\s+/g, '')
}

function localNowDateTime() {
  const now = new Date()
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
}

function defaultIncidentId(seed: number) {
  return `INC-${new Date().getFullYear()}-${String((Date.now() + seed) % 10_000).padStart(4, '0')}`
}

export function parseDateTimeField(raw: unknown): string {
  if (raw == null || raw === '') return ''
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 25_000 && raw < 90_000) {
    // Excel serial date
    const utcMs = Math.round((raw - 25569) * 86_400 * 1000)
    const d = new Date(utcMs)
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 16)
    }
  }
  const value = String(raw).trim()
  if (!value || value === '—' || value === '-') return ''

  // ISO yyyy-mm-dd[T ]hh:mm
  const iso = value.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s,aà]+(\d{1,2})[:hH](\d{2}))?/)
  if (iso) {
    const [, y, m, d, hh = '09', mm = '00'] = iso
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm}`
  }

  // French dd/mm/yyyy [à] hh:mm or hh'h'mm
  const fr = value.match(/(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})(?:[\s,aà]+(\d{1,2})[:hH](\d{2}))?/)
  if (fr) {
    const [, d, m, rawY, hh = '09', mm = '00'] = fr
    const y = rawY.length === 2 ? `20${rawY}` : rawY
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm}`
  }

  const parsed = new Date(value)
  if (!Number.isNaN(parsed.getTime())) {
    return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
  }
  return ''
}

function parseClassification(raw: string): Incident['classification'] {
  const norm = normalize(raw)
  if (norm.includes('critiq') || norm.includes('urgent') || norm.includes('elev') || norm.includes('haut') || norm === '1') return 'Critique'
  if (norm.includes('majeur') || norm.includes('moyen') || norm.includes('import') || norm === '2') return 'Majeur'
  return 'Mineur'
}

function parseTypeAndEquipment(rawType: string, existingEquipment = ''): { type: string; equipment: string } {
  const trimmed = rawType.trim()
  let typeText = trimmed
  let equipment = existingEquipment.trim()

  const parenMatch = trimmed.match(/^([^(]+)\((.+)\)$/)
  if (parenMatch) {
    typeText = parenMatch[1].trim()
    if (!equipment) equipment = parenMatch[2].trim()
  } else if (trimmed.includes('—') && !equipment) {
    const [left, ...rest] = trimmed.split('—')
    typeText = left.trim()
    equipment = rest.join('—').trim()
  }

  const norm = normalize(typeText)
  const matched = incidentTypes.find(candidate => normalize(candidate) === norm || norm.includes(normalize(candidate)))
  if (matched) return { type: matched, equipment }
  if (norm.includes('imprim') || norm.includes('poste') || norm.includes('pc') || norm.includes('ecran') || norm.includes('clavier')) {
    return { type: 'Matériel', equipment }
  }
  if (norm.includes('mail') || norm.includes('outlook') || norm.includes('messag')) return { type: 'Messagerie', equipment }
  if (norm.includes('clim')) return { type: 'Climatisation', equipment }
  if (norm.includes('tel') || norm.includes('sonatel') || norm.includes('fixe')) return { type: 'Téléphonie', equipment }
  if (norm.includes('wifi') || norm.includes('internet') || norm.includes('reseau') || norm.includes('vpn')) return { type: 'Réseau', equipment }
  if (norm.includes('logiciel') || norm.includes('app') || norm.includes('windows') || norm.includes('office')) return { type: 'Logiciel', equipment }
  return { type: trimmed ? 'Autre' : 'Réseau', equipment }
}

function parseClosedFlag(raw: string): boolean {
  const norm = normalize(raw)
  if (!norm || norm === 'non' || norm === 'ouvert' || norm === 'en cours' || norm === 'false' || norm === '0') return false
  return norm.includes('oui') || norm.includes('clotur') || norm.includes('ferm') || norm.includes('resol') || norm === 'true' || norm === '1' || norm === 'x'
}

type FieldKey =
  | 'reporter'
  | 'reportedAt'
  | 'id'
  | 'classification'
  | 'type'
  | 'equipment'
  | 'description'
  | 'cause'
  | 'recordedBy'
  | 'assignee'
  | 'takenAt'
  | 'treatments'
  | 'closed'
  | 'closedAt'
  | 'observations'

const fieldMatchers: Array<{ key: FieldKey; patterns: string[] }> = [
  { key: 'reporter', patterns: ['nometprenomdelapersonnequiasignalelincident', 'personnequiasignale', 'signaleepar', 'signalepar', 'declarant', 'demandeur', 'rapporteur'] },
  { key: 'reportedAt', patterns: ['dateetheuredesignalisationdelincident', 'datedesignalisation', 'dateheuresignalisation', 'datesignalisation', 'signalele'] },
  { key: 'id', patterns: ['numerodidentificationassignealincident', 'numerodidentification', 'nidentification', 'numincident', 'idincident', 'referenceincident'] },
  { key: 'classification', patterns: ['niveaudeclassificationdelincident', 'classification', 'criticite', 'gravite', 'priorite'] },
  { key: 'equipment', patterns: ['equipementconcerne', 'equipement', 'materielconcerne', 'posteconcerne'] },
  { key: 'description', patterns: ['descriptifdelincident', 'descriptiondelincident', 'descriptif', 'description', 'objetdelincident', 'libelle'] },
  { key: 'cause', patterns: ['causedelincident', 'causeprobable', 'cause'] },
  { key: 'recordedBy', patterns: ['responsabledelenregistrement', 'enregistrepar'] },
  { key: 'assignee', patterns: ['responsabledelapriseencharge', 'assignea', 'intervenant', 'technicien'] },
  { key: 'takenAt', patterns: ['dateetheuredelapriseenchargedelincident', 'dateetheuredepriseencharge', 'datedepriseencharge', 'priseenchargele'] },
  { key: 'treatments', patterns: ['traitementsappliquespourlaresolutiondelincident', 'traitementsappliques', 'actionscorrectives', 'traitements', 'resolution'] },
  { key: 'closedAt', patterns: ['dateetheuredelacloture', 'datedecloture', 'cloturele'] },
  { key: 'closed', patterns: ['cloturedelapriseenchargedelincident', 'cloturedelincident', 'cloture', 'statut', 'etat'] },
  { key: 'observations', patterns: ['observations', 'observation', 'commentaires', 'remarques'] },
  { key: 'type', patterns: ['typedelincident', 'typeincident', 'categorie', 'type'] },
]

function matchLabelToField(labelText: string): FieldKey | null {
  const compact = compactNormalize(labelText)
  if (!compact || compact.startsWith('ontsigne') || compact.startsWith('fichedenregistrement')) return null
  for (const { key, patterns } of fieldMatchers) {
    if (patterns.some(pattern => compact === pattern || compact.startsWith(pattern) || (pattern.length >= 10 && compact.includes(pattern)))) {
      return key
    }
  }
  return null
}

function cleanValue(raw: string) {
  const trimmed = raw.replace(/\u00a0/g, ' ').trim()
  return trimmed === '—' || trimmed === '-' ? '' : trimmed
}

function buildIncidentFromMap(values: Partial<Record<FieldKey, string>>, seed: number): { incident: Incident; warnings: string[] } {
  const warnings: string[] = []
  const rawType = cleanValue(values.type ?? '')
  const { type, equipment } = parseTypeAndEquipment(rawType, cleanValue(values.equipment ?? ''))
  const reportedAt = parseDateTimeField(values.reportedAt) || localNowDateTime()
  if (!parseDateTimeField(values.reportedAt)) {
    warnings.push('Date de signalisation non reconnue — valeur actuelle pré-remplie, vérifiez avant validation.')
  }
  const takenAt = parseDateTimeField(values.takenAt)
  const closedAt = parseDateTimeField(values.closedAt)
  const closed = parseClosedFlag(values.closed ?? '') || Boolean(closedAt)
  const id = cleanValue(values.id ?? '') || defaultIncidentId(seed)
  const reporter = cleanValue(values.reporter ?? '')
  const description = cleanValue(values.description ?? '')

  if (!reporter) warnings.push(`${id} : nom de la personne qui a signalé manquant.`)
  if (!description) warnings.push(`${id} : descriptif de l’incident manquant.`)

  return {
    incident: {
      id,
      reportedAt,
      reporter,
      classification: parseClassification(values.classification ?? ''),
      type,
      equipment,
      description,
      cause: cleanValue(values.cause ?? ''),
      recordedBy: cleanValue(values.recordedBy ?? '') || 'Service informatique',
      assignee: cleanValue(values.assignee ?? ''),
      takenAt,
      treatments: cleanValue(values.treatments ?? ''),
      closed,
      closedAt: closed ? closedAt : '',
      observations: cleanValue(values.observations ?? ''),
    },
    warnings,
  }
}

function extractParagraphDirectText(paragraph: Element): string {
  // Extract text directly inside the paragraph, EXCLUDING text inside <w:txbxContent>
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType !== 1) return
    const el = node as Element
    if (el.localName === 'txbxContent' || el.localName === 'AlternateContent' || el.localName === 'pict') return
    if (el.localName === 't') {
      parts.push(el.textContent ?? '')
      return
    }
    if (el.localName === 'tab') {
      parts.push(' ')
      return
    }
    if (el.localName === 'br') {
      parts.push('\n')
      return
    }
    for (const child of Array.from(el.childNodes)) walk(child)
  }
  walk(paragraph)
  return parts.join('')
}

function extractTextBoxText(paragraph: Element): string {
  // Prefer DrawingML <mc:Choice> txbxContent so VML <mc:Fallback> doesn't duplicate text
  const alternateContents = Array.from(paragraph.getElementsByTagName('*')).filter(el => el.localName === 'AlternateContent')
  const containers: Element[] = []
  if (alternateContents.length) {
    for (const alt of alternateContents) {
      const choice = Array.from(alt.childNodes).find((n): n is Element => n.nodeType === 1 && (n as Element).localName === 'Choice')
      const source = choice ?? alt
      const found = Array.from(source.getElementsByTagNameNS(WORD_NS, 'txbxContent'))
      if (found.length) containers.push(...found)
    }
  } else {
    containers.push(...Array.from(paragraph.getElementsByTagNameNS(WORD_NS, 'txbxContent')))
  }

  const lines: string[] = []
  for (const container of containers) {
    const innerParagraphs = Array.from(container.getElementsByTagNameNS(WORD_NS, 'p'))
    for (const inner of innerParagraphs) {
      const line = Array.from(inner.getElementsByTagNameNS(WORD_NS, 't'))
        .map(t => t.textContent ?? '')
        .join('')
        .trim()
      if (line) lines.push(line)
    }
  }
  return lines.join('\n').trim()
}

function splitLabelAndValue(line: string): { field: FieldKey; value: string } | null {
  const colonIdx = line.indexOf(':')
  if (colonIdx > 0) {
    const labelPart = line.slice(0, colonIdx)
    const field = matchLabelToField(labelPart)
    if (field) {
      return { field, value: line.slice(colonIdx + 1).trim() }
    }
  }
  // Sometimes no colon (e.g. standalone heading before rectangle)
  const field = matchLabelToField(line)
  if (field && line.length < 85) {
    return { field, value: '' }
  }
  return null
}

async function parseDocxIncident(file: File): Promise<IncidentImportResult> {
  const archive = await JSZip.loadAsync(await file.arrayBuffer())
  const docEntry = archive.file('word/document.xml')
  if (!docEntry) throw new Error('Le fichier Word (.docx) est invalide ou vide.')
  const xml = new DOMParser().parseFromString(await docEntry.async('text'), 'application/xml')
  if (xml.querySelector('parsererror')) throw new Error('Impossible de lire le contenu XML du document Word.')

  const body = xml.getElementsByTagNameNS(WORD_NS, 'body')[0]
  if (!body) throw new Error('Corps du document Word introuvable.')

  const values: Partial<Record<FieldKey, string>> = {}
  let currentField: FieldKey | null = null
  const rectangleFields = new Set<FieldKey>(['description', 'cause', 'treatments', 'observations'])

  const appendField = (field: FieldKey, text: string) => {
    const cleaned = cleanValue(text)
    if (!cleaned) return
    values[field] = values[field] ? `${values[field]}\n${cleaned}` : cleaned
  }

  for (const child of Array.from(body.childNodes)) {
    if (child.nodeType !== 1) continue
    const el = child as Element

    if (el.localName === 'p') {
      const directText = extractParagraphDirectText(el).replace(/\u00a0/g, ' ').trim()
      const boxText = extractTextBoxText(el)

      if (directText) {
        if (compactNormalize(directText).startsWith('ontsigne')) {
          currentField = null
          continue
        }
        const matched = splitLabelAndValue(directText)
        if (matched) {
          currentField = matched.field
          if (matched.value) appendField(matched.field, matched.value)
        } else if (currentField && rectangleFields.has(currentField)) {
          appendField(currentField, directText)
        }
      }

      if (boxText && currentField) {
        appendField(currentField, boxText)
      }
    } else if (el.localName === 'tbl') {
      // Support Word forms structured as Label | Value tables
      const rows = Array.from(el.getElementsByTagNameNS(WORD_NS, 'tr'))
      for (const row of rows) {
        const cells = Array.from(row.getElementsByTagNameNS(WORD_NS, 'tc')).map(cell =>
          Array.from(cell.getElementsByTagNameNS(WORD_NS, 'p'))
            .map(p => Array.from(p.getElementsByTagNameNS(WORD_NS, 't')).map(t => t.textContent ?? '').join('').trim())
            .filter(Boolean)
            .join('\n'),
        )
        if (cells.length >= 2) {
          const field = matchLabelToField(cells[0])
          if (field) {
            appendField(field, cells.slice(1).join(' ').trim())
            currentField = field
          }
        } else if (cells.length === 1 && cells[0]) {
          const matched = splitLabelAndValue(cells[0])
          if (matched) {
            currentField = matched.field
            if (matched.value) appendField(matched.field, matched.value)
          } else if (currentField && rectangleFields.has(currentField)) {
            appendField(currentField, cells[0])
          }
        }
      }
    }
  }

  const { incident, warnings } = buildIncidentFromMap(values, 0)
  return {
    candidates: [{ incident, sourceFile: file.name }],
    warnings,
  }
}

async function parseLegacyDocIncident(file: File): Promise<IncidentImportResult> {
  const rawText = await extractOfficeText(file)
  const lines = rawText.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(Boolean)
  const values: Partial<Record<FieldKey, string>> = {}
  let currentField: FieldKey | null = null
  const rectangleFields = new Set<FieldKey>(['description', 'cause', 'treatments', 'observations'])

  for (const line of lines) {
    if (compactNormalize(line).startsWith('ontsigne')) break
    const matched = splitLabelAndValue(line)
    if (matched) {
      currentField = matched.field
      if (matched.value) {
        values[matched.field] = values[matched.field] ? `${values[matched.field]}\n${matched.value}` : matched.value
      }
    } else if (currentField && rectangleFields.has(currentField)) {
      values[currentField] = values[currentField] ? `${values[currentField]}\n${line}` : line
    }
  }

  const { incident, warnings } = buildIncidentFromMap(values, 0)
  return {
    candidates: [{ incident, sourceFile: file.name }],
    warnings,
  }
}

async function parseSpreadsheetIncidents(file: File): Promise<IncidentImportResult> {
  const xlsx = await import('xlsx')
  const workbook = xlsx.read(await file.arrayBuffer(), { type: 'array', cellDates: false })
  const candidates: IncidentImportResult['candidates'] = []
  const warnings: string[] = []

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: true })
    if (!rows.length) continue

    // 1. Check if sheet is a tabular list of incidents (header row matches >= 3 incident fields)
    let headerRowIndex = -1
    let columnMap: Partial<Record<number, FieldKey>> = {}

    for (let r = 0; r < Math.min(rows.length, 10); r++) {
      const row = rows[r] ?? []
      const map: Partial<Record<number, FieldKey>> = {}
      let hits = 0
      row.forEach((cell, colIndex) => {
        const text = String(cell ?? '').trim()
        if (!text) return
        const field = matchLabelToField(text)
        if (field) {
          map[colIndex] = field
          hits++
        }
      })
      if (hits >= 3) {
        headerRowIndex = r
        columnMap = map
        break
      }
    }

    if (headerRowIndex >= 0) {
      for (let r = headerRowIndex + 1; r < rows.length; r++) {
        const row = rows[r] ?? []
        const hasAnyValue = row.some(cell => String(cell ?? '').trim() !== '')
        if (!hasAnyValue) continue
        const values: Partial<Record<FieldKey, string>> = {}
        for (const [colStr, field] of Object.entries(columnMap)) {
          const rawCell = row[Number(colStr)]
          if (rawCell == null || String(rawCell).trim() === '') continue
          if (field === 'reportedAt' || field === 'takenAt' || field === 'closedAt') {
            values[field] = parseDateTimeField(rawCell) || String(rawCell).trim()
          } else {
            values[field!] = String(rawCell).trim()
          }
        }
        if (!values.description && !values.reporter && !values.id) continue
        const built = buildIncidentFromMap(values, r)
        candidates.push({ incident: built.incident, sourceFile: file.name, sourceSheet: sheetName })
        warnings.push(...built.warnings)
      }
      continue
    }

    // 2. Fallback: Form-style Excel sheet (Label in column A, Value in column B/C)
    const formValues: Partial<Record<FieldKey, string>> = {}
    let formHits = 0
    for (const row of rows) {
      const label = String(row[0] ?? '').trim()
      if (!label) continue
      const field = matchLabelToField(label)
      if (field) {
        formHits++
        const valueCell = row.slice(1).find(cell => String(cell ?? '').trim() !== '')
        if (valueCell != null) {
          formValues[field] = (field === 'reportedAt' || field === 'takenAt' || field === 'closedAt')
            ? parseDateTimeField(valueCell) || String(valueCell).trim()
            : String(valueCell).trim()
        }
      }
    }
    if (formHits >= 3) {
      const built = buildIncidentFromMap(formValues, candidates.length)
      candidates.push({ incident: built.incident, sourceFile: file.name, sourceSheet: sheetName })
      warnings.push(...built.warnings)
    } else {
      warnings.push(`Onglet « ${sheetName} » ignoré : aucune colonne ou rubrique d’incident reconnue.`)
    }
  }

  return { candidates, warnings }
}

export async function parseIncidentFile(file: File): Promise<IncidentImportResult> {
  const extension = file.name.split('.').pop()?.toLocaleLowerCase('fr-FR')
  if (extension === 'docx') return parseDocxIncident(file)
  if (extension === 'doc') return parseLegacyDocIncident(file)
  if (extension === 'xlsx' || extension === 'xls' || extension === 'csv') return parseSpreadsheetIncidents(file)
  throw new Error('Format non pris en charge. Utilisez une fiche Word (.docx, .doc) ou un fichier Excel/CSV (.xlsx, .xls, .csv).')
}
