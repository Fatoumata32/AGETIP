import { AlignmentType, Document, Footer, HeadingLevel, Packer, PageNumber, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx'
import JSZip from 'jszip'
import type { Incident } from './types'
import type { ReportPayload } from './reportTypes'
import { downloadBlob, safeFilename } from './fileUtils'

function makeWordTable(rows: string[][], header: string[]) {
  const borders = {
    top: { style: 'single' as const, size: 1, color: 'D9E1E8' },
    bottom: { style: 'single' as const, size: 1, color: 'D9E1E8' },
    left: { style: 'single' as const, size: 1, color: 'D9E1E8' },
    right: { style: 'single' as const, size: 1, color: 'D9E1E8' },
    insideHorizontal: { style: 'single' as const, size: 1, color: 'D9E1E8' },
    insideVertical: { style: 'single' as const, size: 1, color: 'D9E1E8' },
  }
  const cell = (value: string, isHeader = false) => new TableCell({
    width: { size: 100 / header.length, type: WidthType.PERCENTAGE },
    shading: isHeader ? { fill: '01592E' } : undefined,
    borders,
    children: [new Paragraph({ children: [new TextRun({ text: value || '—', bold: isHeader, color: isHeader ? 'FFFFFF' : '26384B', size: 19 })] })],
  })
  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    columnWidths: Array.from({ length: header.length }, () => Math.floor(9000 / header.length)),
    rows: [new TableRow({ tableHeader: true, children: header.map(value => cell(value, true)) }), ...rows.map(row => new TableRow({ children: header.map((_, index) => cell(row[index] ?? '')) }))],
  })
}

export async function exportReportWord(report: ReportPayload) {
  const headers = Object.keys(report.data[0] ?? { Information: '' })
  const table = makeWordTable(report.data.map(row => headers.map(header => String(row[header] ?? ''))), headers)
  const children: (Paragraph | Table)[] = [
    new Paragraph({ children: [new TextRun({ text: 'AGETIP', bold: true, color: '01592E', size: 23 })], spacing: { after: 90 } }),
    new Paragraph({ text: report.title, heading: HeadingLevel.TITLE }),
    new Paragraph({ children: [new TextRun({ text: 'Période couverte : ', bold: true }), new TextRun(report.period)] }),
    new Paragraph({ children: [new TextRun({ text: 'Généré le : ', bold: true }), new TextRun(report.generatedAt)], spacing: { after: 250 } }),
  ]
  if (report.sections.includes('Indicateurs clés')) {
    children.push(new Paragraph({ text: 'Synthèse', heading: HeadingLevel.HEADING_1 }))
    const metrics = report.analysis.metrics.map(([label, value]) => `${label} : ${value}`).join('   |   ')
    children.push(new Paragraph(metrics || `${report.data.length} enregistrement(s) sur la période.`))
  }
  if (report.sections.includes('Graphiques') && report.analysis.chartData.length) {
    const distribution = report.analysis.chartData.map(([label, count]) => `${label} : ${count}`).join('   |   ')
    children.push(new Paragraph({ text: report.analysis.chartTitle, heading: HeadingLevel.HEADING_1 }))
    children.push(new Paragraph(distribution))
  }
  if (report.sections.includes('Répartitions détaillées')) {
    report.analysis.detailTables?.forEach(detail => {
      children.push(new Paragraph({ text: detail.title, heading: HeadingLevel.HEADING_1 }))
      children.push(makeWordTable(detail.rows, ['Élément', 'Valeur']))
    })
  }
  if (report.sections.includes('Conclusions')) {
    children.push(new Paragraph({ text: 'Conclusion', heading: HeadingLevel.HEADING_1 }))
    children.push(new Paragraph(report.analysis.conclusion))
    if (report.analysis.observations?.length) {
      children.push(new Paragraph({ text: 'Points de vigilance', heading: HeadingLevel.HEADING_2 }))
      report.analysis.observations.forEach(observation => children.push(new Paragraph({ text: observation, bullet: { level: 0 } })))
    }
  }
  children.push(new Paragraph({ children: [new TextRun({ text: report.dataSource, italics: true, color: '7A5A15', size: 16 })], spacing: { before: 220, after: 220 } }))
  if (report.sections.includes('Détail des enregistrements')) {
    children.push(new Paragraph({ text: 'Détail des données', heading: HeadingLevel.HEADING_1 }), table)
  }
  const document = new Document({
    sections: [{
      properties: { page: { margin: { top: 850, right: 850, bottom: 900, left: 850 } } },
      children,
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun('AGETIP — Informatique & technique · Page '), new TextRun({ children: [PageNumber.CURRENT] })] })] }) },
    }],
  })
  downloadBlob(await Packer.toBlob(document), `${safeFilename(report.title)}.docx`)
}

export async function exportIncidentWord(incident: Incident) {
  const response = await fetch('/templates/FICHE-D-INCIDENT.docx')
  if (!response.ok) throw new Error(`Le modèle Word officiel est indisponible (${response.status}).`)
  const archive = await JSZip.loadAsync(await response.arrayBuffer())
  const content = archive.file('word/document.xml')
  if (!content) throw new Error('Le modèle Word ne contient pas son document principal.')
  const xml = new DOMParser().parseFromString(await content.async('text'), 'application/xml')
  if (xml.querySelector('parsererror')) throw new Error('Le document Word officiel est illisible.')
  const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('fr').replace(/[^a-z0-9]/g, '')

  const body = xml.getElementsByTagNameNS(ns, 'body')[0]
  if (!body) throw new Error('Le corps du modèle Word officiel est introuvable.')
  const topParagraphs = Array.from(body.childNodes).filter(
    (node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p',
  )

  const createStyledRun = (textValue: string) => {
    const run = xml.createElementNS(ns, 'w:r')
    const rPr = xml.createElementNS(ns, 'w:rPr')
    const fonts = xml.createElementNS(ns, 'w:rFonts')
    fonts.setAttributeNS(ns, 'w:ascii', 'Times New Roman')
    fonts.setAttributeNS(ns, 'w:hAnsi', 'Times New Roman')
    fonts.setAttributeNS(ns, 'w:cs', 'Times New Roman')
    rPr.appendChild(fonts)
    run.appendChild(rPr)
    const text = xml.createElementNS(ns, 'w:t')
    text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
    text.textContent = textValue
    run.appendChild(text)
    return run
  }

  const fillTextBox = (boxParagraph: Element, value: string) => {
    const containers = Array.from(boxParagraph.getElementsByTagNameNS(ns, 'txbxContent'))
    if (!containers.length) return false
    const lines = (value || '—').replace(/\r\n/g, '\n').split('\n')
    for (const container of containers) {
      while (container.firstChild) container.removeChild(container.firstChild)
      for (const line of lines) {
        const p = xml.createElementNS(ns, 'w:p')
        const pPr = xml.createElementNS(ns, 'w:pPr')
        const spacing = xml.createElementNS(ns, 'w:spacing')
        spacing.setAttributeNS(ns, 'w:after', '40')
        spacing.setAttributeNS(ns, 'w:line', '240')
        spacing.setAttributeNS(ns, 'w:lineRule', 'auto')
        pPr.appendChild(spacing)
        p.appendChild(pPr)
        p.appendChild(createStyledRun(line))
        container.appendChild(p)
      }
    }
    return true
  }

  const formatDateTime = (raw: string) => {
    if (!raw) return '—'
    const parsed = new Date(raw)
    if (Number.isNaN(parsed.getTime())) return raw.replace('T', ' ')
    return parsed.toLocaleString('fr-FR', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
    })
  }

  const fields: ReadonlyArray<{ label: string; value: string; inRectangle?: boolean }> = [
    { label: 'Nom et Prénom de la personne qui a signalé l’incident', value: incident.reporter },
    { label: 'Date et heure de signalisation de l’incident', value: formatDateTime(incident.reportedAt) },
    { label: 'Numéro d’identification assigné à l’incident', value: incident.id },
    { label: 'Niveau de classification de l’incident', value: incident.classification },
    { label: 'Type', value: incident.equipment ? `${incident.type} (${incident.equipment})` : incident.type },
    { label: 'Descriptif de l’incident', value: incident.description, inRectangle: true },
    { label: 'Cause', value: incident.cause, inRectangle: true },
    { label: 'Responsable de l’enregistrement', value: incident.recordedBy },
    { label: 'Responsable de la prise en charge', value: incident.assignee },
    { label: 'Date et heure de la prise en charge de l’incident', value: formatDateTime(incident.takenAt) },
    { label: 'Traitements appliqués pour la résolution de l’incident', value: incident.treatments, inRectangle: true },
    { label: 'Clôture de la prise en charge de l’incident', value: incident.closed ? 'Oui' : 'Non' },
    { label: 'Date et heure de la clôture', value: incident.closed ? formatDateTime(incident.closedAt) : '—' },
    { label: 'Observations', value: incident.observations, inRectangle: true },
  ]

  for (const field of fields) {
    const targetNorm = normalize(field.label)
    const index = topParagraphs.findIndex(item => normalize(item.textContent ?? '').includes(targetNorm))
    if (index === -1) throw new Error(`Le champ « ${field.label} » est absent du modèle Word officiel.`)
    const paragraph = topParagraphs[index]

    if (field.inRectangle) {
      let filled = false
      for (let lookahead = index + 1; lookahead < Math.min(index + 4, topParagraphs.length); lookahead++) {
        if (fillTextBox(topParagraphs[lookahead], field.value)) {
          filled = true
          break
        }
      }
      if (!filled) {
        paragraph.appendChild(createStyledRun(` ${field.value || '—'}`))
      }
    } else {
      paragraph.appendChild(createStyledRun(` ${field.value || '—'}`))
    }
  }

  archive.file('word/document.xml', new XMLSerializer().serializeToString(xml))
  const blob = await archive.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
  downloadBlob(blob, `${safeFilename(incident.id)}-fiche-incident.docx`)
}
