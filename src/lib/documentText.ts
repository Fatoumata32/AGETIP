import JSZip from 'jszip'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { extractOfficeText } from '../invoiceImport'

const indexedTextLimit = 120_000
const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

async function extractDocxWithRectangles(file: File): Promise<string> {
  try {
    const archive = await JSZip.loadAsync(await file.arrayBuffer())
    const docEntry = archive.file('word/document.xml')
    if (docEntry) {
      const xml = new DOMParser().parseFromString(await docEntry.async('text'), 'application/xml')
      if (!xml.querySelector('parsererror')) {
        const body = xml.getElementsByTagNameNS(WORD_NS, 'body')[0]
        if (body) {
          const lines: string[] = []
          for (const child of Array.from(body.childNodes)) {
            if (child.nodeType !== 1) continue
            const el = child as Element
            if (el.localName === 'p') {
              // Direct text excluding AlternateContent/pict
              const directParts: string[] = []
              const walkDirect = (node: Node) => {
                if (node.nodeType !== 1) return
                const e = node as Element
                if (e.localName === 'txbxContent' || e.localName === 'AlternateContent' || e.localName === 'pict') return
                if (e.localName === 't') { directParts.push(e.textContent ?? ''); return }
                if (e.localName === 'tab') { directParts.push(' '); return }
                for (const c of Array.from(e.childNodes)) walkDirect(c)
              }
              walkDirect(el)
              const direct = directParts.join('').trim()
              if (direct) lines.push(direct)

              // Rectangle textbox text (preferring DrawingML Choice to avoid duplicates)
              const alts = Array.from(el.getElementsByTagName('*')).filter(node => node.localName === 'AlternateContent')
              const boxes = alts.length
                ? alts.flatMap(alt => {
                    const choice = Array.from(alt.childNodes).find(
                      (n): n is Element => n.nodeType === 1 && (n as Element).localName === 'Choice',
                    )
                    return Array.from((choice ?? alt).getElementsByTagNameNS(WORD_NS, 'txbxContent'))
                  })
                : Array.from(el.getElementsByTagNameNS(WORD_NS, 'txbxContent'))
              for (const box of boxes) {
                for (const p of Array.from(box.getElementsByTagNameNS(WORD_NS, 'p'))) {
                  const boxLine = Array.from(p.getElementsByTagNameNS(WORD_NS, 't')).map(t => t.textContent ?? '').join('').trim()
                  if (boxLine) lines.push(boxLine)
                }
              }
            } else if (el.localName === 'tbl') {
              for (const row of Array.from(el.getElementsByTagNameNS(WORD_NS, 'tr'))) {
                const cells = Array.from(row.getElementsByTagNameNS(WORD_NS, 'tc'))
                  .map(cell => Array.from(cell.getElementsByTagNameNS(WORD_NS, 't')).map(t => t.textContent ?? '').join('').trim())
                  .filter(Boolean)
                if (cells.length) lines.push(cells.join(' | '))
              }
            }
          }
          const combined = lines.join('\n').trim()
          if (combined) return combined
        }
      }
    }
  } catch (error) {
    console.warn(`Extraction XML directe ignorée pour ${file.name}, bascule sur officeParser.`, error)
  }
  return extractOfficeText(file)
}

export async function extractReferenceText(file: File): Promise<string> {
  const extension = file.name.split('.').pop()?.toLocaleLowerCase('fr-FR')
  let text: string

  if (extension === 'txt' || extension === 'md' || extension === 'markdown') {
    text = await file.text()
  } else if (extension === 'docx') {
    text = await extractDocxWithRectangles(file)
  } else if (extension === 'doc') {
    text = await extractOfficeText(file)
  } else if (extension === 'xlsx' || extension === 'xls' || extension === 'csv') {
    const xlsx = await import('xlsx')
    const workbook = xlsx.read(await file.arrayBuffer(), { type: 'array', cellDates: false })
    const sheetTexts: string[] = []
    for (const sheetName of workbook.SheetNames) {
      const sheet = workbook.Sheets[sheetName]
      const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false })
      const lines = rows
        .map(row => row.map(cell => String(cell ?? '').trim()).filter(Boolean).join(' | '))
        .filter(Boolean)
      if (lines.length) sheetTexts.push(`[Feuille: ${sheetName}]\n${lines.join('\n')}`)
    }
    text = sheetTexts.join('\n\n')
  } else if (extension === 'pdf') {
    const pdfjs = await import('pdfjs-dist')
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
    const document = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise
    const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
      const page = await document.getPage(index + 1)
      const content = await page.getTextContent()
      return content.items
        .filter(item => 'str' in item)
        .map(item => 'str' in item ? item.str : '')
        .join(' ')
    }))
    text = pages.join('\n\n')
  } else {
    throw new Error('Format non pris en charge pour l’indexation. Utilisez PDF, Word (.docx/.doc), Excel (.xlsx/.xls/.csv), texte ou Markdown.')
  }

  const normalized = text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!normalized) throw new Error(`Aucun texte exploitable n’a été trouvé dans ${file.name}.`)
  return normalized.slice(0, indexedTextLimit)
}
