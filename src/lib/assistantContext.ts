import type { EditableRecord, OperationalData, PersonnelRecord, ReferenceDocument } from './firebaseData'
import type { Incident } from '../types'

type AssistantContextInput = {
  question: string
  incidents: Incident[]
  operationalRecords: OperationalData
  tonerMovements: EditableRecord[]
  personnel: PersonnelRecord[]
  documents: ReferenceDocument[]
  documentContext?: string
  documentSources?: string[]
}

export type RoutedAssistantContext = {
  context: string
  sources: string[]
}

function normalize(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-FR')
}

function tokenize(text: string): string[] {
  const stopWords = new Set([
    'les', 'des', 'une', 'pour', 'dans', 'avec', 'sur', 'par', 'que', 'qui', 'est', 'sont',
    'comment', 'quel', 'quels', 'quelle', 'quelles', 'combien', 'cette', 'fait', 'avoir',
    'etre', 'nous', 'vous', 'mon', 'ton', 'son', 'nos', 'vos', 'leurs', 'plus', 'tout', 'tous',
  ])
  return [...new Set(
    (normalize(text).match(/[a-z0-9]{2,}/g) ?? []).filter(token => !stopWords.has(token)),
  )]
}

function scoreText(text: string, terms: string[]): number {
  if (!terms.length) return 0
  const norm = normalize(text)
  let score = 0
  for (const term of terms) {
    if (norm.includes(term)) score += term.length >= 5 ? 2 : 1
  }
  return score
}

function minutesBetween(startRaw: string, endRaw: string): number | null {
  if (!startRaw || !endRaw) return null
  const start = new Date(startRaw)
  const end = new Date(endRaw)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
  const diff = Math.round((end.getTime() - start.getTime()) / 60_000)
  return diff >= 0 ? diff : null
}

export function formatDurationMinutes(minutes: number | null): string {
  if (minutes === null) return 'non renseignée'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const remMin = minutes % 60
  if (hours < 24) return remMin ? `${hours}h ${remMin}min` : `${hours}h`
  const days = Math.floor(hours / 24)
  const remHours = hours % 24
  return remHours ? `${days}j ${remHours}h` : `${days}j`
}

function formatIncidentLine(incident: Incident): string {
  const responseMin = minutesBetween(incident.reportedAt, incident.takenAt)
  const resolutionMin = incident.closed ? minutesBetween(incident.reportedAt, incident.closedAt) : null
  const parts = [
    `[${incident.id}]`,
    `Date: ${incident.reportedAt.replace('T', ' ')}`,
    `Statut: ${incident.closed ? 'Clôturé' : 'Ouvert'}`,
    `Type: ${incident.type}`,
    `Criticité: ${incident.classification}`,
    incident.equipment ? `Équipement: ${incident.equipment}` : '',
    incident.reporter ? `Signalé par: ${incident.reporter}` : '',
    incident.assignee ? `Pris en charge par: ${incident.assignee}` : '',
    `Descriptif: ${incident.description}`,
    incident.cause ? `Cause: ${incident.cause}` : '',
    incident.treatments ? `Solution/Traitements: ${incident.treatments}` : '',
    responseMin !== null ? `Délai prise en charge: ${formatDurationMinutes(responseMin)}` : '',
    resolutionMin !== null ? `Temps de résolution: ${formatDurationMinutes(resolutionMin)}` : '',
    incident.observations ? `Observations: ${incident.observations}` : '',
  ]
  return parts.filter(Boolean).join(' | ')
}

export function buildRoutedAssistantContext({
  question,
  incidents,
  operationalRecords,
  tonerMovements,
  personnel,
  documents,
  documentContext = '',
  documentSources = [],
}: AssistantContextInput): RoutedAssistantContext {
  const terms = tokenize(question)
  const qNorm = normalize(question)
  const currentYear = String(new Date().getFullYear())
  const mentionedYear = question.match(/\b(20\d{2})\b/)?.[1]
  const targetYear = mentionedYear ?? currentYear

  const sources: string[] = []
  const sections: string[] = []

  // 1. Annual & Global Incident Intelligence (Causes, Solutions, Resolution Durations)
  const yearIncidents = incidents.filter(inc => inc.reportedAt.startsWith(targetYear))
  const effectiveIncidents = yearIncidents.length ? yearIncidents : incidents
  const openIncidents = effectiveIncidents.filter(inc => !inc.closed)
  const resolvedIncidents = effectiveIncidents.filter(inc => inc.closed)

  const resolutionDurations = resolvedIncidents
    .map(inc => minutesBetween(inc.reportedAt, inc.closedAt))
    .filter((m): m is number => m !== null)
  const avgResolution = resolutionDurations.length
    ? Math.round(resolutionDurations.reduce((sum, v) => sum + v, 0) / resolutionDurations.length)
    : null

  const byType = new Map<string, { total: number; open: number; closed: number; durations: number[] }>()
  for (const inc of effectiveIncidents) {
    const entry = byType.get(inc.type) ?? { total: 0, open: 0, closed: 0, durations: [] }
    entry.total += 1
    if (inc.closed) {
      entry.closed += 1
      const dur = minutesBetween(inc.reportedAt, inc.closedAt)
      if (dur !== null) entry.durations.push(dur)
    } else {
      entry.open += 1
    }
    byType.set(inc.type, entry)
  }

  const typeStats = [...byType.entries()].map(([type, stat]) => {
    const avg = stat.durations.length
      ? formatDurationMinutes(Math.round(stat.durations.reduce((s, v) => s + v, 0) / stat.durations.length))
      : 'n/d'
    return `${type}: ${stat.total} (${stat.open} ouvert(s), ${stat.closed} clôturé(s), temps moyen: ${avg})`
  })

  sections.push([
    `=== SYNTHÈSE DES INCIDENTS (${yearIncidents.length ? `ANNÉE ${targetYear}` : 'HISTORIQUE COMPLET'}) ===`,
    `Total incidents plateforme: ${incidents.length} | Année ${targetYear}: ${yearIncidents.length} | Ouverts: ${openIncidents.length} | Clôturés: ${resolvedIncidents.length}`,
    `Temps moyen de résolution: ${formatDurationMinutes(avgResolution)}`,
    typeStats.length ? `Répartition par type: ${typeStats.join(' ; ')}` : '',
  ].filter(Boolean).join('\n'))

  // Rank incidents by relevance to the question, prioritizing resolved cases with causes/treatments
  const rankedIncidents = incidents
    .map(incident => {
      const fullText = [
        incident.id, incident.reportedAt, incident.type, incident.classification,
        incident.equipment, incident.description, incident.cause, incident.treatments,
        incident.reporter, incident.assignee, incident.observations,
      ].join(' ')
      let score = scoreText(fullText, terms)
      if (incident.reportedAt.startsWith(targetYear)) score += 1
      if (incident.treatments || incident.cause) score += 1
      return { incident, score }
    })
    .sort((a, b) => b.score - a.score || b.incident.reportedAt.localeCompare(a.incident.reportedAt))

  const selectedIncidents = rankedIncidents.slice(0, 18).map(item => item.incident)
  if (selectedIncidents.length) {
    sections.push(
      `=== FICHES D’INCIDENTS PERTINENTES (CAUSES, SOLUTIONS & DURÉES) ===\n` +
      selectedIncidents.map(formatIncidentLine).join('\n'),
    )
    sources.push(`Incidents (${effectiveIncidents.length} fiche(s) ${yearIncidents.length ? targetYear : 'au total'})`)
  }

  // 2. Module Routing across the entire AGETIP platform
  const asksInvoices = /facture|sonatel|montant|fcfa|depense|budget|cout|payer|valider|fixe|passerelle|africatip/.test(qNorm)
  const asksEquipment = /parc|equipement|materiel|ordinateur|pc|ecran|imprimante|panne|poste|inventaire|inv-/.test(qNorm)
  const asksClim = /clim|climatisation|btu|serveur|temperature|froid/.test(qNorm)
  const asksToner = /cartouche|toner|stock|encre|seuil|mouvement|commander|rupture/.test(qNorm)
  const asksMaintenance = /maintenance|entretien|echeance|planifi|preventi|intervention|calendrier/.test(qNorm)
  const asksPersonnel = /personnel|employe|collaborateur|equipe|service|direction|email|mail|qui est|contact/.test(qNorm)
  const asksOverview = /tout|global|synthese|resume|bilan|etat|situation|plateforme|rapport/.test(qNorm)

  // Factures SONATEL
  const invoices = operationalRecords['Factures SONATEL']
  if (invoices.length && (asksInvoices || asksOverview || invoices.some(r => scoreText(Object.values(r).join(' '), terms) > 0))) {
    const totalAmount = invoices.reduce((s, r) => s + (Number(r.amount) || 0), 0)
    const pending = invoices.filter(r => r.status === 'À valider')
    const matched = invoices
      .map(r => ({ r, s: scoreText(Object.values(r).join(' '), terms) }))
      .sort((a, b) => b.s - a.s || (b.r.date ?? '').localeCompare(a.r.date ?? ''))
      .slice(0, asksInvoices ? 15 : 6)
      .map(x => x.r)
    sections.push([
      `=== FACTURES SONATEL ===`,
      `Total: ${invoices.length} facture(s), cumul ${totalAmount.toLocaleString('fr-FR')} FCFA, ${pending.length} à valider.`,
      ...matched.map(r => `- ${r.reference} | ${r.period || r.date} | ${r.category} | ${r.designation} | ${Number(r.amount || 0).toLocaleString('fr-FR')} FCFA | Statut: ${r.status}`),
    ].join('\n'))
    sources.push(`Factures SONATEL (${invoices.length})`)
  }

  // Parc informatique
  const devices = operationalRecords['Parc informatique']
  if (devices.length && (asksEquipment || asksOverview || devices.some(r => scoreText(Object.values(r).join(' '), terms) > 0))) {
    const broken = devices.filter(d => d.status === 'En panne')
    const matched = devices
      .map(r => ({ r, s: scoreText(Object.values(r).join(' '), terms) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, asksEquipment ? 20 : 8)
      .map(x => x.r)
    sections.push([
      `=== PARC INFORMATIQUE ===`,
      `Total: ${devices.length} équipement(s), dont ${broken.length} en panne.`,
      ...matched.map(d => `- ${d.reference} | ${d.designation} | Affectation: ${d.holder || 'non renseignée'} | Statut: ${d.status}`),
    ].join('\n'))
    sources.push(`Parc informatique (${devices.length})`)
  }

  // Climatisation
  const clims = operationalRecords.Climatisation
  if (clims.length && (asksClim || asksOverview || clims.some(r => scoreText(Object.values(r).join(' '), terms) > 0))) {
    sections.push([
      `=== CLIMATISATION ===`,
      ...clims.map(c => `- ${c.reference} | ${c.designation} | ${c.capacity} | Statut: ${c.status}`),
    ].join('\n'))
    sources.push(`Climatisation (${clims.length})`)
  }

  // Cartouches & Mouvements
  const toners = operationalRecords['Cartouches (stock)']
  if ((toners.length || tonerMovements.length) && (asksToner || asksOverview || toners.some(r => scoreText(Object.values(r).join(' '), terms) > 0))) {
    const low = toners.filter(t => Number(t.stock) <= Number(t.minimumStock))
    sections.push([
      `=== STOCK CARTOUCHES & MOUVEMENTS ===`,
      `Références: ${toners.length}, sous le seuil minimum: ${low.length}.`,
      ...toners.map(t => `- ${t.reference} | ${t.designation} (${t.compatibility}) | Stock: ${t.stock} (seuil min: ${t.minimumStock}) | État: ${t.status}`),
      ...(tonerMovements.length ? ['Mouvements récents :', ...tonerMovements.slice(0, 8).map(m => `  * ${m.date} | ${m.movement} x${m.quantity} | ${m.designation} | Motif: ${m.reason}`)] : []),
    ].join('\n'))
    sources.push(`Stock cartouches (${toners.length})`)
  }

  // Maintenances
  const maintenances = operationalRecords.Maintenances
  if (maintenances.length && (asksMaintenance || asksOverview || maintenances.some(r => scoreText(Object.values(r).join(' '), terms) > 0))) {
    sections.push([
      `=== MAINTENANCES ===`,
      ...maintenances.slice(0, 15).map(m => `- ${m.reference} | ${m.date} | ${m.designation} | Statut: ${m.status}`),
    ].join('\n'))
    sources.push(`Maintenances (${maintenances.length})`)
  }

  // Personnel
  if (personnel.length && (asksPersonnel || asksOverview || personnel.some(p => scoreText(`${p.name} ${p.email} ${p.position} ${p.department}`, terms) > 0))) {
    const matched = personnel
      .map(p => ({ p, s: scoreText(`${p.name} ${p.email} ${p.position} ${p.department}`, terms) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, asksPersonnel ? 25 : 10)
      .map(x => x.p)
    sections.push([
      `=== RÉPERTOIRE DU PERSONNEL ===`,
      ...matched.map(p => `- ${p.name} | ${p.position || 'Fonction n/d'} | ${p.department || 'Service n/d'} | ${p.email}`),
    ].join('\n'))
    sources.push(`Personnel (${personnel.length})`)
  }

  // 3. Uploaded Reference / AI Training Documents
  if (documentContext) {
    sections.push(`=== DOCUMENTS DE RÉFÉRENCE & BASE DE CONNAISSANCES ===\n${documentContext}`)
    sources.push(...documentSources)
  } else if (documents.length) {
    sections.push(`=== DOCUMENTS DE RÉFÉRENCE DISPONIBLES ===\n${documents.map(d => `- ${d.name}`).join('\n')}`)
  }

  const combined = sections.join('\n\n').slice(0, 38_000)
  return {
    context: combined,
    sources: [...new Set(sources)],
  }
}
