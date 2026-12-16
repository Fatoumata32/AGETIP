import JSZip from 'jszip'
import officeParserBundleUrl from '@jose.espana/docstream/dist/officeparser.browser.js?url'

export const invoiceCategories = ['Fixe', 'Personnel', 'Passerelle', 'Africatip'] as const
export type InvoiceCategory = (typeof invoiceCategories)[number]

export type InvoiceImportCandidate = {
  id: string
  category: InvoiceCategory | ''
  period: string
  date: string
  amount: string
  sourceFile: string
  sourceSheet: string
  sourceExtract: string
  replaceExisting: boolean
}

export type InvoiceImportResult = {
  candidates: Omit<InvoiceImportCandidate, 'id' | 'replaceExisting'>[]
  warnings: string[]
}

const monthNames = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
const monthAliases: Record<string, number> = {
  janvier: 1, janv: 1,
  fevrier: 2, fevr: 2,
  mars: 3,
  avril: 4, avr: 4,
  mai: 5,
  juin: 6,
  juillet: 7, juil: 7,
  aout: 8,
  septembre: 9, sept: 9,
  octobre: 10, oct: 10,
  novembre: 11, nov: 11,
  decembre: 12, dec: 12,
}

function normalize(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr-FR').trim()
}

export function parseInvoicePeriod(value: string): string {
  const normalized = normalize(value)
  const monthPattern = Object.keys(monthAliases).sort((a, b) => b.length - a.length).join('|')
  const match = normalized.match(new RegExp(`\\b(${monthPattern})\\b[^0-9]{0,8}(20\\d{2})\\b`))
  if (match) {
    const month = monthAliases[match[1]]
    return `${match[2]}-${String(month).padStart(2, '0')}`
  }
  const numeric = normalized.match(/\b(0?[1-9]|1[0-2])[\s._/-]+(20\d{2})\b/)
  if (numeric) return `${numeric[2]}-${String(Number(numeric[1])).padStart(2, '0')}`
  return ''
}

export function invoicePeriodKey(period: string | undefined, date: string | undefined): string {
  const fromPeriod = period ? parseInvoicePeriod(period) : ''
  if (fromPeriod) return fromPeriod
  return /^\d{4}-\d{2}/.test(date ?? '') ? (date as string).slice(0, 7) : ''
}

export function invoicePeriodLabel(period: string) {
  const match = period.match(/^(\d{4})-(\d{2})$/)
  if (!match) return period
  const month = Number(match[2])
  return month >= 1 && month <= 12 ? `${monthNames[month - 1][0].toLocaleUpperCase('fr-FR')}${monthNames[month - 1].slice(1)} ${match[1]}` : period
}

function amountValue(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.round(value))
  if (typeof value !== 'string') return ''
  const digits = value.replace(/[^\d]/g, '')
  return digits || ''
}

function textValue(value: unknown) {
  return value == null ? '' : String(value).trim()
}

function findCellAmount(rows: unknown[][], matcher: (label: string, row: unknown[]) => boolean): string {
  for (const row of rows) {
    const label = normalize(row.map(textValue).join(' '))
    if (matcher(label, row)) {
      const preferred = amountValue(row[2])
      if (preferred && Number(preferred) > 0) return preferred
      // Fallback: scan remaining cells from right to left for a positive amount
      for (let col = row.length - 1; col >= 0; col--) {
        if (col === 2) continue
        const candidate = amountValue(row[col])
        if (candidate && Number(candidate) >= 100) return candidate
      }
    }
  }
  return ''
}

function categoryTotals(rows: unknown[][]): Array<{ category: InvoiceCategory; amount: string; label: string }> {
  const definitions: Array<{ category: InvoiceCategory; matcher: (label: string, row: unknown[]) => boolean }> = [
    { category: 'Personnel', matcher: (_label, row) => /total\s+personnel/.test(normalize(textValue(row[0]))) || normalize(textValue(row[1])) === 'personnel' },
    { category: 'Passerelle', matcher: (_label, row) => ['passerelle', 'passerelles'].includes(normalize(textValue(row[1]))) || /total\s+passerelle/.test(normalize(textValue(row[0]))) },
    { category: 'Africatip', matcher: (_label, row) => normalize(textValue(row[0])) === 'africatip' || normalize(textValue(row[1])) === 'africatip' || /total\s+africatip/.test(normalize(textValue(row[0]))) },
    { category: 'Fixe', matcher: (_label, row) => /total\s+fixe/.test(normalize(textValue(row[0]))) || normalize(textValue(row[1])) === 'fixe' },
  ]

  return definitions.flatMap(({ category, matcher }) => {
    const amount = findCellAmount(rows, matcher)
    return amount ? [{ category, amount, label: `${category} : ${Number(amount).toLocaleString('fr-FR')} FCFA` }] : []
  })
}

function parseTabularInvoiceRows(fileName: string, sheetName: string, rows: unknown[][]): InvoiceImportResult['candidates'] {
  let headerIndex = -1
  let catCol = -1
  let periodCol = -1
  let dateCol = -1
  let amountCol = -1
  let descCol = -1

  for (let r = 0; r < Math.min(rows.length, 8); r++) {
    const headers = (rows[r] ?? []).map(cell => normalize(textValue(cell)))
    const foundAmount = headers.findIndex(h => h.includes('montant') || h.includes('total') || h.includes('fcfa'))
    const foundCat = headers.findIndex(h => h.includes('categorie') || h.includes('type') || h.includes('ligne'))
    const foundPeriod = headers.findIndex(h => h.includes('periode') || h.includes('mois'))
    const foundDate = headers.findIndex(h => h.includes('date'))
    const foundDesc = headers.findIndex(h => h.includes('designation') || h.includes('libelle') || h.includes('objet'))
    if (foundAmount >= 0 && (foundCat >= 0 || foundPeriod >= 0 || foundDate >= 0)) {
      headerIndex = r
      amountCol = foundAmount
      catCol = foundCat
      periodCol = foundPeriod
      dateCol = foundDate
      descCol = foundDesc
      break
    }
  }
  if (headerIndex === -1) return []

  const results: InvoiceImportResult['candidates'] = []
  for (let r = headerIndex + 1; r < rows.length; r++) {
    const row = rows[r] ?? []
    const amount = amountValue(row[amountCol])
    if (!amount || Number(amount) <= 0) continue
    const rawCat = catCol >= 0 ? textValue(row[catCol]) : ''
    const rawDesc = descCol >= 0 ? textValue(row[descCol]) : ''
    const rawPeriod = periodCol >= 0 ? textValue(row[periodCol]) : ''
    const rawDate = dateCol >= 0 ? textValue(row[dateCol]) : ''
    const category = wordCategory(`${fileName} ${sheetName}`, `${rawCat} ${rawDesc}`)
    const period = parseInvoicePeriod(rawPeriod) || parseInvoicePeriod(rawDate) || parseInvoicePeriod(sheetName) || parseInvoicePeriod(fileName)
    const isoDate = /^\d{4}-\d{2}-\d{2}/.test(rawDate) ? rawDate.slice(0, 10) : monthStart(period)
    results.push({
      category,
      period,
      date: isoDate,
      amount,
      sourceFile: fileName,
      sourceSheet: sheetName,
      sourceExtract: row.map(textValue).filter(Boolean).join(' · ').slice(0, 300),
    })
  }
  return results
}

function wordCategory(filename: string, text: string): InvoiceCategory | '' {
  const value = normalize(`${filename} ${text}`)
  if (/\bafricatip\b/.test(value)) return 'Africatip'
  if (/\bpasserelles?\b/.test(value)) return 'Passerelle'
  if (/\bpersonnel\b/.test(value)) return 'Personnel'
  if (/\bfixe\b/.test(value)) return 'Fixe'
  return ''
}

function wordAmount(text: string): string {
  const normalized = normalize(text)
  const match = normalized.match(/(?:montant(?:\s+(?:total|ttc))?|total(?:\s+(?:facture|ttc|a\s+payer))?|net\s+a\s+payer)[^0-9]{0,30}([\d][\d\s.,\u00a0]*)/i)
  return match ? amountValue(match[1]) : ''
}

function monthStart(period: string) {
  return period ? `${period}-01` : ''
}

function headerPeriod(rows: unknown[][]) {
  for (const row of rows.slice(0, 8)) {
    const month = row.map(textValue).map(normalize).find(value => monthAliases[value] !== undefined)
    const year = row.map(textValue).find(value => /^20\d{2}$/.test(value))
    if (month && year) return `${year}-${String(monthAliases[month]).padStart(2, '0')}`
  }
  return parseInvoicePeriod(rows.slice(0, 8).flat().map(textValue).join(' '))
}

function spreadsheetCandidates(fileName: string, workbook: {
  SheetNames: string[]
  Sheets: Record<string, unknown>
}, xlsx: typeof import('xlsx')): InvoiceImportResult {
  const candidates: InvoiceImportResult['candidates'] = []
  const warnings: string[] = []

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName] as import('xlsx').WorkSheet
    const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true })
    const sheetPeriod = parseInvoicePeriod(sheetName)
    const headerText = rows.slice(0, 8).flat().map(textValue).join(' ')
    const headerPeriodValue = headerPeriod(rows)
    const headerPeriodTextValue = parseInvoicePeriod(headerText)
    const headerPeriodIsInconsistent = Boolean(headerPeriodValue && headerPeriodTextValue && headerPeriodValue !== headerPeriodTextValue)
    const period = sheetPeriod || headerPeriodValue
    if (!period) {
      warnings.push(`Onglet « ${sheetName} » ignoré : mois et année introuvables dans son nom ou son en-tête.`)
      continue
    }
    if (sheetPeriod && headerPeriodValue && sheetPeriod !== headerPeriodValue) {
      warnings.push(`Onglet « ${sheetName} » : l’en-tête structuré mentionne ${invoicePeriodLabel(headerPeriodValue)} ; la période de l’onglet (${invoicePeriodLabel(sheetPeriod)}) a été retenue.`)
    } else if (sheetPeriod && headerPeriodIsInconsistent) {
      warnings.push(`Onglet « ${sheetName} » : l’en-tête contient aussi une ancienne mention « ${invoicePeriodLabel(headerPeriodTextValue)} » ; la période de l’onglet a été retenue.`)
    }

    const totals = categoryTotals(rows)
    if (!totals.length) {
      const tabular = parseTabularInvoiceRows(fileName, sheetName, rows)
      if (tabular.length) {
        candidates.push(...tabular)
        continue
      }
      warnings.push(`Onglet « ${sheetName} » ignoré : aucun total de catégorie ou tableau de factures exploitable n’a été trouvé.`)
      continue
    }

    for (const total of totals) {
      candidates.push({
        category: total.category,
        period,
        date: monthStart(period),
        amount: total.amount,
        sourceFile: fileName,
        sourceSheet: sheetName,
        sourceExtract: total.label,
      })
    }
  }

  return { candidates, warnings }
}

type BrowserOfficeParser = {
  parseOffice: (file: ArrayBuffer) => Promise<{ toText: () => string }>
}

declare global {
  interface Window {
    officeParser?: BrowserOfficeParser
  }
}

let officeParserReady: Promise<BrowserOfficeParser> | undefined

function loadOfficeParser(): Promise<BrowserOfficeParser> {
  const loadedParser = window.officeParser
  if (loadedParser?.parseOffice) return Promise.resolve(loadedParser)
  if (officeParserReady) return officeParserReady

  const loading = new Promise<BrowserOfficeParser>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = import.meta.env.DEV ? '/__docstream/officeparser.browser.js' : officeParserBundleUrl
    script.async = true
    script.onload = () => {
      const parser = window.officeParser
      if (parser?.parseOffice) resolve(parser)
      else reject(new Error('Le module de lecture Word s’est chargé sans exposer son API navigateur.'))
    }
    script.onerror = () => reject(new Error('Le module de lecture Word n’a pas pu être chargé.'))
    document.head.append(script)
  }).catch(error => {
    officeParserReady = undefined
    throw error
  })
  officeParserReady = loading
  return loading
}

async function readEmbeddedDocxWorkbooks(fileName: string, buffer: ArrayBuffer): Promise<InvoiceImportResult | null> {
  try {
    const archive = await JSZip.loadAsync(buffer)
    const embeddedFiles = Object.keys(archive.files).filter(name =>
      /^word\/embeddings\/.+\.(xlsx|xls)$/i.test(name),
    )
    if (!embeddedFiles.length) return null

    const xlsx = await import('xlsx')
    const allCandidates: InvoiceImportResult['candidates'] = []
    const allWarnings: string[] = []
    for (const embeddedName of embeddedFiles) {
      const entry = archive.file(embeddedName)
      if (!entry) continue
      const workbook = xlsx.read(await entry.async('arraybuffer'), { type: 'array', cellDates: false })
      const parsed = spreadsheetCandidates(fileName, workbook, xlsx)
      allCandidates.push(...parsed.candidates)
      allWarnings.push(...parsed.warnings)
    }
    if (allCandidates.length) return { candidates: allCandidates, warnings: allWarnings }
  } catch (error) {
    console.warn(`Lecture des objets Excel incorporés ignorée pour ${fileName}.`, error)
  }
  return null
}

async function wordCandidate(file: File): Promise<InvoiceImportResult> {
  const buffer = await file.arrayBuffer()
  const isDocx = file.name.toLocaleLowerCase('fr-FR').endsWith('.docx')
  if (isDocx) {
    const embedded = await readEmbeddedDocxWorkbooks(file.name, buffer)
    if (embedded && embedded.candidates.length) return embedded
  }

  let text = ''
  try {
    const parser = await loadOfficeParser()
    const ast = await parser.parseOffice(buffer)
    text = ast.toText()
  } catch (error) {
    if (!isDocx) throw error
    // Direct XML fallback for .docx if officeParser fails
    const archive = await JSZip.loadAsync(buffer)
    const docXml = await archive.file('word/document.xml')?.async('text')
    if (docXml) {
      const xml = new DOMParser().parseFromString(docXml, 'application/xml')
      text = Array.from(xml.getElementsByTagName('*'))
        .filter(el => el.localName === 't')
        .map(el => el.textContent ?? '')
        .join(' ')
    }
  }

  const period = parseInvoicePeriod(file.name) || parseInvoicePeriod(text)
  const category = wordCategory(file.name, text)
  const amount = wordAmount(text)

  return {
    candidates: [{
      category,
      period,
      date: monthStart(period),
      amount,
      sourceFile: file.name,
      sourceSheet: '',
      sourceExtract: text.replace(/\s+/g, ' ').trim().slice(0, 600),
    }],
    warnings: [
      ...(!period ? [`${file.name} : mois et année introuvables ; complétez la période dans l’aperçu.`] : []),
      ...(!category ? [`${file.name} : catégorie non reconnue ; sélectionnez-la dans l’aperçu.`] : []),
      ...(!amount ? [`${file.name} : aucun montant lisible n’a été trouvé ; saisissez-le dans l’aperçu.`] : []),
    ],
  }
}

export async function extractOfficeText(file: File) {
  const parser = await loadOfficeParser()
  const ast = await parser.parseOffice(await file.arrayBuffer())
  return ast.toText()
}

export async function parseInvoiceFile(file: File): Promise<InvoiceImportResult> {
  const extension = file.name.split('.').pop()?.toLocaleLowerCase('fr-FR')
  if (extension === 'doc' || extension === 'docx') return wordCandidate(file)
  if (extension === 'xls' || extension === 'xlsx' || extension === 'csv') {
    const xlsx = await import('xlsx')
    const workbook = xlsx.read(await file.arrayBuffer(), { type: 'array', cellDates: false })
    return spreadsheetCandidates(file.name, workbook, xlsx)
  }
  throw new Error('Format non pris en charge. Utilisez un fichier .xls, .xlsx, .csv, .doc ou .docx.')
}
