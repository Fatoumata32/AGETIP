import { randomUUID } from 'node:crypto'
import { loadWorkspaceForSession } from './dataStore.js'
import { normalizeFrench, searchKnowledgeBaseHybrid, tokenizeFrench, trigramSimilarity } from './rag.js'
import { getRoleCapabilities } from './rbac.js'
import type {
  ActionProposal,
  EditableRecord,
  Incident,
  IncidentClassification,
  McpSessionContext,
  PersonnelRecord,
} from './types.js'
import { searchWeb } from './webSearch.js'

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

function median(values: number[]): number | null {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid]
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10)
}

function nowLocalDateTime(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function textMatchScore(haystack: string, query: string): number {
  const qNorm = normalizeFrench(query).trim()
  if (!qNorm) return 0
  const hNorm = normalizeFrench(haystack)
  const tokens = tokenizeFrench(query)
  let score = 0
  if (hNorm.includes(qNorm)) score += 6
  for (const token of tokens) {
    if (hNorm.includes(token)) {
      score += token.length >= 5 ? 3 : 1.5
    }
  }
  if (score === 0 && qNorm.length >= 4) {
    const tri = trigramSimilarity(qNorm, haystack.slice(0, 500))
    if (tri >= 0.16) score += tri * 4
  }
  return score
}

function matchesPerson(text: string | undefined, member: PersonnelRecord): boolean {
  if (!text) return false
  const haystack = normalizeFrench(text)
  const fullName = normalizeFrench(member.name.trim())
  if (fullName && haystack.includes(fullName)) return true
  const email = normalizeFrench(member.email.trim())
  if (email && haystack.includes(email)) return true
  const parts = fullName.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    const lastName = parts[parts.length - 1]
    const firstInitial = parts[0][0]
    if (
      lastName.length >= 3 &&
      (haystack.includes(`${firstInitial}. ${lastName}`) ||
        haystack.includes(`m. ${lastName}`) ||
        haystack.includes(`mme ${lastName}`))
    ) {
      return true
    }
  }
  return false
}

function nextSequentialCode(prefix: string, existingCodes: string[], padLength: number): string {
  let maxNum = 0
  const regex = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`, 'i')
  for (const code of existingCodes) {
    const match = code.trim().match(regex)
    if (match) {
      const n = Number(match[1])
      if (Number.isFinite(n) && n > maxNum) maxNum = n
    }
  }
  return `${prefix}${String(maxNum + 1).padStart(padLength, '0')}`
}

export type ToolExecutionResult = {
  data: Record<string, unknown>
  summary: string
  isError?: boolean
}

// 1. get_dashboard_overview
export async function handleGetDashboardOverview(session: McpSessionContext): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const caps = getRoleCapabilities(session.role)
  const openIncidents = ws.incidents.filter(i => !i.closed)
  const criticalOpen = openIncidents.filter(i => i.classification === 'Critique')
  const devices = ws.operationalRecords['Parc informatique']
  const brokenDevices = devices.filter(d => normalizeFrench(d.status || '').includes('panne'))
  const clims = ws.operationalRecords.Climatisation
  const alertClims = clims.filter(c => {
    const st = normalizeFrench(c.status || '')
    return st.includes('traiter') || st.includes('panne') || st.includes('entretien')
  })
  const toners = ws.operationalRecords['Cartouches (stock)']
  const lowToners = toners.filter(t => Number(t.stock) <= Number(t.minimumStock))
  const maintenances = ws.operationalRecords.Maintenances
  const pendingMaintenances = maintenances.filter(m => !normalizeFrench(m.status || '').includes('termin'))

  const overview: Record<string, unknown> = {
    role: session.role,
    asOf: new Date().toISOString(),
    incidents: {
      total: ws.incidents.length,
      open: openIncidents.length,
      closed: ws.incidents.length - openIncidents.length,
      criticalOpen: criticalOpen.length,
    },
    parcInformatique: {
      total: devices.length,
      enPanne: brokenDevices.length,
    },
    climatisation: {
      total: clims.length,
      aTraiter: alertClims.length,
    },
    cartouchesStock: {
      references: toners.length,
      sousSeuilOuRupture: lowToners.length,
      totalMouvements: ws.tonerMovements.length,
    },
    maintenances: {
      total: maintenances.length,
      enCoursOuPlanifiees: pendingMaintenances.length,
    },
    personnel: {
      total: ws.personnel.length,
    },
    documentsReference: {
      total: ws.documents.length,
      indexesAvecTexte: ws.documents.filter(d => Boolean(d.inlineText)).length,
    },
  }

  if (caps.canReadInvoices) {
    const invoices = ws.operationalRecords['Factures SONATEL']
    const totalAmountXof = invoices.reduce((sum, inv) => sum + (Number(inv.amount) || 0), 0)
    const pendingValidation = invoices.filter(inv => inv.status === 'À valider').length
    overview.facturesSonatel = {
      total: invoices.length,
      montantTotalXof: totalAmountXof,
      aValider: pendingValidation,
    }
  } else {
    overview.facturesSonatel = {
      restricted: true,
      message: 'Accès réservé aux rôles finance et admin.',
    }
  }

  return {
    data: overview,
    summary: `Vue globale: ${openIncidents.length} incident(s) ouvert(s), ${brokenDevices.length} équipement(s) en panne, ${lowToners.length} toner(s) bas, ${pendingMaintenances.length} maintenance(s) active(s)`,
  }
}

// 2. get_platform_alerts
export async function handleGetPlatformAlerts(
  session: McpSessionContext,
  args: { includeMedium?: boolean; upcomingDays?: number },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const caps = getRoleCapabilities(session.role)
  const includeMedium = args.includeMedium ?? true
  const upcomingDays = Math.max(1, Math.min(args.upcomingDays ?? 30, 180))
  const today = todayIsoDate()
  const horizonDate = new Date(`${today}T12:00:00`)
  horizonDate.setDate(horizonDate.getDate() + upcomingDays)
  const horizonIso = horizonDate.toISOString().slice(0, 10)

  type AlertItem = {
    severity: 'Critique' | 'Haute' | 'Moyenne'
    module: string
    reference: string
    title: string
    detail: string
  }
  const alerts: AlertItem[] = []

  // Critical & Major open incidents
  for (const inc of ws.incidents.filter(i => !i.closed)) {
    if (inc.classification === 'Critique') {
      alerts.push({
        severity: 'Critique',
        module: 'Incidents',
        reference: inc.id,
        title: `Incident critique ouvert — ${inc.equipment || inc.type}`,
        detail: `${inc.description} (signalé le ${inc.reportedAt.replace('T', ' ')}, assigné à ${inc.assignee || 'non assigné'})`,
      })
    } else if (inc.classification === 'Majeur') {
      alerts.push({
        severity: 'Haute',
        module: 'Incidents',
        reference: inc.id,
        title: `Incident majeur ouvert — ${inc.equipment || inc.type}`,
        detail: `${inc.description} (assigné à ${inc.assignee || 'non assigné'})`,
      })
    }
  }

  // Broken IT equipment
  for (const eq of ws.operationalRecords['Parc informatique']) {
    if (normalizeFrench(eq.status || '').includes('panne')) {
      alerts.push({
        severity: 'Haute',
        module: 'Parc informatique',
        reference: eq.reference,
        title: `Équipement en panne — ${eq.designation}`,
        detail: `Affectation: ${eq.holder || 'non renseignée'} | Statut: ${eq.status}`,
      })
    }
  }

  // AC issues
  for (const clim of ws.operationalRecords.Climatisation) {
    const st = normalizeFrench(clim.status || '')
    if (st.includes('panne') || st.includes('traiter') || st.includes('hs')) {
      const isServerRoom = normalizeFrench(clim.designation || '').includes('serveur')
      alerts.push({
        severity: isServerRoom ? 'Critique' : 'Haute',
        module: 'Climatisation',
        reference: clim.reference,
        title: `Climatisation ${clim.status} — ${clim.designation}`,
        detail: `Capacité: ${clim.capacity || 'n/d'}${isServerRoom ? ' (zone critique salle serveur)' : ''}`,
      })
    }
  }

  // Low or empty toner stock
  for (const toner of ws.operationalRecords['Cartouches (stock)']) {
    const stock = Number(toner.stock) || 0
    const min = Number(toner.minimumStock) || 0
    if (stock <= 0) {
      alerts.push({
        severity: 'Haute',
        module: 'Cartouches (stock)',
        reference: toner.reference,
        title: `Rupture de stock — ${toner.designation}`,
        detail: `Stock: 0 (seuil minimum: ${min}) | Compatibilité: ${toner.compatibility || 'n/d'}`,
      })
    } else if (stock <= min) {
      alerts.push({
        severity: 'Moyenne',
        module: 'Cartouches (stock)',
        reference: toner.reference,
        title: `Stock bas — ${toner.designation}`,
        detail: `Stock: ${stock} / seuil minimum: ${min}`,
      })
    }
  }

  // Overdue or upcoming maintenances
  for (const maint of ws.operationalRecords.Maintenances) {
    if (normalizeFrench(maint.status || '').includes('termin')) continue
    if (maint.date && maint.date < today) {
      alerts.push({
        severity: 'Haute',
        module: 'Maintenances',
        reference: maint.reference,
        title: `Maintenance échue — ${maint.designation}`,
        detail: `Date prévue: ${maint.date} | Statut: ${maint.status}`,
      })
    } else if (maint.date && maint.date <= horizonIso) {
      alerts.push({
        severity: 'Moyenne',
        module: 'Maintenances',
        reference: maint.reference,
        title: `Maintenance à venir (${maint.date}) — ${maint.designation}`,
        detail: `Statut: ${maint.status}`,
      })
    }
  }

  // Pending SONATEL invoices (only if finance/admin)
  if (caps.canReadInvoices) {
    for (const inv of ws.operationalRecords['Factures SONATEL']) {
      if (inv.status === 'À valider') {
        alerts.push({
          severity: 'Moyenne',
          module: 'Factures SONATEL',
          reference: inv.reference,
          title: `Facture à valider — ${inv.designation}`,
          detail: `Période: ${inv.period || inv.date} | Montant: ${(Number(inv.amount) || 0).toLocaleString('fr-FR')} FCFA`,
        })
      }
    }
  }

  const severityOrder = { Critique: 0, Haute: 1, Moyenne: 2 }
  const filtered = alerts
    .filter(a => includeMedium || a.severity !== 'Moyenne')
    .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity])

  const counts = {
    critique: filtered.filter(a => a.severity === 'Critique').length,
    haute: filtered.filter(a => a.severity === 'Haute').length,
    moyenne: filtered.filter(a => a.severity === 'Moyenne').length,
  }

  return {
    data: {
      totalAlerts: filtered.length,
      counts,
      alerts: filtered,
    },
    summary: `${filtered.length} alerte(s) (${counts.critique} critique(s), ${counts.haute} haute(s), ${counts.moyenne} moyenne(s))`,
  }
}

// 3. search_incidents
export async function handleSearchIncidents(
  session: McpSessionContext,
  args: {
    query?: string
    status?: 'all' | 'open' | 'closed'
    classification?: IncidentClassification
    type?: string
    equipment?: string
    assignee?: string
    reporter?: string
    year?: string
    dateFrom?: string
    dateTo?: string
    limit?: number
  },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const limit = Math.max(1, Math.min(args.limit ?? 20, 50))

  let filtered = ws.incidents.filter(inc => {
    if (args.status === 'open' && inc.closed) return false
    if (args.status === 'closed' && !inc.closed) return false
    if (args.classification && inc.classification !== args.classification) return false
    if (args.type && !normalizeFrench(inc.type).includes(normalizeFrench(args.type))) return false
    if (args.equipment && !normalizeFrench(inc.equipment).includes(normalizeFrench(args.equipment))) return false
    if (args.assignee && !normalizeFrench(inc.assignee).includes(normalizeFrench(args.assignee))) return false
    if (args.reporter && !normalizeFrench(inc.reporter).includes(normalizeFrench(args.reporter))) return false
    if (args.year && !inc.reportedAt.startsWith(args.year)) return false
    const datePart = inc.reportedAt.slice(0, 10)
    if (args.dateFrom && datePart < args.dateFrom) return false
    if (args.dateTo && datePart > args.dateTo) return false
    return true
  })

  if (args.query?.trim()) {
    const q = args.query.trim()
    const scored = filtered
      .map(inc => {
        const hay = [
          inc.id, inc.type, inc.classification, inc.equipment, inc.description,
          inc.cause, inc.treatments, inc.reporter, inc.assignee, inc.observations,
        ].join(' ')
        return { inc, score: textMatchScore(hay, q) }
      })
      .filter(item => item.score > 0)
      .sort((a, b) => b.score - a.score || b.inc.reportedAt.localeCompare(a.inc.reportedAt))
    filtered = scored.map(item => item.inc)
  } else {
    filtered = [...filtered].sort((a, b) => b.reportedAt.localeCompare(a.reportedAt))
  }

  const sliced = filtered.slice(0, limit).map(inc => {
    const responseMinutes = minutesBetween(inc.reportedAt, inc.takenAt)
    const resolutionMinutes = inc.closed ? minutesBetween(inc.reportedAt, inc.closedAt) : null
    return {
      ...inc,
      statusLabel: inc.closed ? 'Clôturé' : 'Ouvert',
      responseTime: formatDurationMinutes(responseMinutes),
      resolutionTime: formatDurationMinutes(resolutionMinutes),
    }
  })

  return {
    data: {
      totalMatched: filtered.length,
      returned: sliced.length,
      incidents: sliced,
    },
    summary: `${filtered.length} incident(s) trouvé(s) (${sliced.length} affiché(s))`,
  }
}

// 4. analyze_incidents
export async function handleAnalyzeIncidents(
  session: McpSessionContext,
  args: { year?: string; dateFrom?: string; dateTo?: string; type?: string },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)

  const scoped = ws.incidents.filter(inc => {
    if (args.year && !inc.reportedAt.startsWith(args.year)) return false
    const d = inc.reportedAt.slice(0, 10)
    if (args.dateFrom && d < args.dateFrom) return false
    if (args.dateTo && d > args.dateTo) return false
    if (args.type && !normalizeFrench(inc.type).includes(normalizeFrench(args.type))) return false
    return true
  })

  const open = scoped.filter(i => !i.closed)
  const closed = scoped.filter(i => i.closed)

  const resolutionMins = closed
    .map(i => minutesBetween(i.reportedAt, i.closedAt))
    .filter((v): v is number => v !== null)
  const responseMins = scoped
    .map(i => minutesBetween(i.reportedAt, i.takenAt))
    .filter((v): v is number => v !== null)

  const avgRes = resolutionMins.length
    ? Math.round(resolutionMins.reduce((s, v) => s + v, 0) / resolutionMins.length)
    : null
  const medRes = median(resolutionMins)
  const avgResp = responseMins.length
    ? Math.round(responseMins.reduce((s, v) => s + v, 0) / responseMins.length)
    : null

  const byTypeMap = new Map<string, { total: number; open: number; closed: number; critical: number; durations: number[] }>()
  const byClassification: Record<string, number> = { Critique: 0, Majeur: 0, Mineur: 0 }
  const byMonth = new Map<string, number>()
  const byAssignee = new Map<string, { total: number; open: number; closed: number }>()
  const byEquipment = new Map<string, number>()
  const byCause = new Map<string, number>()

  for (const inc of scoped) {
    byClassification[inc.classification] = (byClassification[inc.classification] ?? 0) + 1

    const tEntry = byTypeMap.get(inc.type) ?? { total: 0, open: 0, closed: 0, critical: 0, durations: [] }
    tEntry.total += 1
    if (inc.classification === 'Critique') tEntry.critical += 1
    if (inc.closed) {
      tEntry.closed += 1
      const dur = minutesBetween(inc.reportedAt, inc.closedAt)
      if (dur !== null) tEntry.durations.push(dur)
    } else {
      tEntry.open += 1
    }
    byTypeMap.set(inc.type, tEntry)

    const month = inc.reportedAt.slice(0, 7) || 'Inconnu'
    byMonth.set(month, (byMonth.get(month) ?? 0) + 1)

    const assignee = inc.assignee?.trim() || 'Non assigné'
    const aEntry = byAssignee.get(assignee) ?? { total: 0, open: 0, closed: 0 }
    aEntry.total += 1
    if (inc.closed) aEntry.closed += 1
    else aEntry.open += 1
    byAssignee.set(assignee, aEntry)

    if (inc.equipment?.trim()) {
      byEquipment.set(inc.equipment.trim(), (byEquipment.get(inc.equipment.trim()) ?? 0) + 1)
    }
    if (inc.cause?.trim()) {
      byCause.set(inc.cause.trim(), (byCause.get(inc.cause.trim()) ?? 0) + 1)
    }
  }

  const byType = [...byTypeMap.entries()]
    .map(([type, stat]) => ({
      type,
      total: stat.total,
      open: stat.open,
      closed: stat.closed,
      critical: stat.critical,
      avgResolution: formatDurationMinutes(
        stat.durations.length ? Math.round(stat.durations.reduce((s, v) => s + v, 0) / stat.durations.length) : null,
      ),
    }))
    .sort((a, b) => b.total - a.total)

  const resolvedWithSolutions = closed
    .filter(i => i.cause?.trim() || i.treatments?.trim())
    .slice(0, 8)
    .map(i => ({
      id: i.id,
      type: i.type,
      equipment: i.equipment,
      description: i.description,
      cause: i.cause,
      treatments: i.treatments,
      resolutionTime: formatDurationMinutes(minutesBetween(i.reportedAt, i.closedAt)),
    }))

  return {
    data: {
      scope: {
        year: args.year ?? 'toutes',
        dateFrom: args.dateFrom ?? null,
        dateTo: args.dateTo ?? null,
        type: args.type ?? 'tous',
      },
      kpis: {
        total: scoped.length,
        open: open.length,
        closed: closed.length,
        closureRatePercent: scoped.length ? Math.round((closed.length / scoped.length) * 100) : 0,
        criticalTotal: byClassification.Critique ?? 0,
        criticalOpen: open.filter(i => i.classification === 'Critique').length,
        avgResponseTime: formatDurationMinutes(avgResp),
        avgResolutionTime: formatDurationMinutes(avgRes),
        medianResolutionTime: formatDurationMinutes(medRes),
        datedResolvedCount: resolutionMins.length,
      },
      byClassification,
      byType,
      byMonth: [...byMonth.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, count]) => ({ month, count })),
      byAssignee: [...byAssignee.entries()].map(([assignee, stat]) => ({ assignee, ...stat })).sort((a, b) => b.total - a.total),
      topAffectedEquipment: [...byEquipment.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([equipment, count]) => ({ equipment, count })),
      topDocumentedCauses: [...byCause.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([cause, count]) => ({ cause, count })),
      sampleResolvedSolutions: resolvedWithSolutions,
    },
    summary: `Analytique incidents: ${scoped.length} total (${open.length} ouverts, ${closed.length} clôturés), MTTR moyen ${formatDurationMinutes(avgRes)}`,
  }
}

// 5. diagnose_similar_incidents
export async function handleDiagnoseSimilarIncidents(
  session: McpSessionContext,
  args: { symptom: string; equipment?: string; type?: string; limit?: number },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const limit = Math.max(1, Math.min(args.limit ?? 6, 15))
  const combinedQuery = [args.symptom, args.equipment, args.type].filter(Boolean).join(' ')

  const ranked = ws.incidents
    .map(inc => {
      const hay = [
        inc.description, inc.cause, inc.treatments, inc.type, inc.equipment, inc.observations,
      ].join(' ')
      let score = textMatchScore(hay, combinedQuery)
      if (args.type && normalizeFrench(inc.type) === normalizeFrench(args.type)) score += 3
      if (args.equipment && normalizeFrench(inc.equipment).includes(normalizeFrench(args.equipment))) score += 3.5
      // Boost resolved tickets with real cause/treatment knowledge
      if (inc.closed) score += 2.5
      if (inc.treatments?.trim()) score += 3.5
      if (inc.cause?.trim()) score += 2
      return { inc, score }
    })
    .filter(item => item.score >= 2)
    .sort((a, b) => b.score - a.score || Number(b.inc.closed) - Number(a.inc.closed))
    .slice(0, limit)

  // Recommend best assignee from matched tickets
  const assigneeCounts = new Map<string, number>()
  const resolutionDurations: number[] = []
  for (const { inc } of ranked) {
    if (inc.assignee?.trim()) {
      assigneeCounts.set(inc.assignee.trim(), (assigneeCounts.get(inc.assignee.trim()) ?? 0) + (inc.closed ? 2 : 1))
    }
    if (inc.closed) {
      const dur = minutesBetween(inc.reportedAt, inc.closedAt)
      if (dur !== null) resolutionDurations.push(dur)
    }
  }
  const recommendedAssignee = [...assigneeCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  const expectedResolution = resolutionDurations.length
    ? formatDurationMinutes(Math.round(resolutionDurations.reduce((s, v) => s + v, 0) / resolutionDurations.length))
    : 'données insuffisantes'

  // Cross-reference uploaded knowledge-base procedures
  const rag = ws.documents.length
    ? await searchKnowledgeBaseHybrid({
        documents: ws.documents,
        query: combinedQuery,
        topK: 3,
      })
    : { mode: 'bm25' as const, totalDocuments: 0, indexedChunks: 0, hits: [] }

  return {
    data: {
      query: combinedQuery,
      matchedIncidentsCount: ranked.length,
      recommendedAssignee,
      expectedResolutionTime: expectedResolution,
      similarIncidents: ranked.map(({ inc, score }) => ({
        id: inc.id,
        relevanceScore: Number(score.toFixed(1)),
        status: inc.closed ? 'Clôturé' : 'Ouvert',
        classification: inc.classification,
        type: inc.type,
        equipment: inc.equipment,
        description: inc.description,
        cause: inc.cause || 'Non renseignée',
        treatments: inc.treatments || 'Non renseigné',
        assignee: inc.assignee,
        resolutionTime: inc.closed ? formatDurationMinutes(minutesBetween(inc.reportedAt, inc.closedAt)) : 'En cours',
      })),
      relatedProcedures: rag.hits.map(hit => ({
        documentName: hit.documentName,
        section: hit.section,
        score: hit.score,
        excerpt: hit.excerpt,
      })),
    },
    summary: `${ranked.length} incident(s) similaire(s) et ${rag.hits.length} procédure(s) corrélée(s)`,
  }
}

// 6. get_equipment_360
export async function handleGetEquipment360(
  session: McpSessionContext,
  args: { query?: string; category?: 'all' | 'informatique' | 'climatisation'; status?: string },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const category = args.category ?? 'all'

  type AssetItem = { module: 'Parc informatique' | 'Climatisation'; record: EditableRecord }
  const assets: AssetItem[] = []
  if (category === 'all' || category === 'informatique') {
    for (const r of ws.operationalRecords['Parc informatique']) {
      assets.push({ module: 'Parc informatique', record: r })
    }
  }
  if (category === 'all' || category === 'climatisation') {
    for (const r of ws.operationalRecords.Climatisation) {
      assets.push({ module: 'Climatisation', record: r })
    }
  }

  let filtered = assets.filter(asset => {
    if (args.status && !normalizeFrench(asset.record.status || '').includes(normalizeFrench(args.status))) {
      return false
    }
    return true
  })

  if (args.query?.trim()) {
    const qNorm = normalizeFrench(args.query.trim())
    const exactMatches = filtered.filter(asset => {
      const hay = normalizeFrench(Object.values(asset.record).join(' '))
      return normalizeFrench(asset.record.reference) === qNorm || hay.includes(qNorm)
    })
    if (exactMatches.length) {
      filtered = exactMatches.sort((a, b) => {
        const aExact = Number(normalizeFrench(a.record.reference) === qNorm)
        const bExact = Number(normalizeFrench(b.record.reference) === qNorm)
        return bExact - aExact
      })
    } else {
      filtered = filtered
        .map(asset => ({ asset, score: textMatchScore(Object.values(asset.record).join(' '), args.query!) }))
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .map(item => item.asset)
    }
  }

  const enriched = filtered.slice(0, 25).map(({ module, record }) => {
    const refNorm = normalizeFrench(record.reference)
    const desNorm = normalizeFrench(record.designation)
    const linkedIncidents = ws.incidents.filter(inc => {
      const eq = normalizeFrench(inc.equipment)
      return (refNorm && eq.includes(refNorm)) || (desNorm.length >= 4 && eq.includes(desNorm))
    })
    const openInc = linkedIncidents.filter(i => !i.closed)
    const criticalInc = openInc.filter(i => i.classification === 'Critique')
    const linkedMaint = ws.operationalRecords.Maintenances.filter(m => {
      const hay = normalizeFrench(`${m.reference} ${m.designation}`)
      return (refNorm && hay.includes(refNorm)) || (desNorm.length >= 4 && hay.includes(desNorm))
    })

    const statusNorm = normalizeFrench(record.status || '')
    const isBroken = statusNorm.includes('panne') || statusNorm.includes('traiter')
    const riskLevel =
      criticalInc.length > 0 || (isBroken && openInc.length > 0)
        ? 'Élevé'
        : isBroken || openInc.length > 0
          ? 'Moyen'
          : 'Faible'

    return {
      module,
      reference: record.reference,
      designation: record.designation,
      status: record.status || 'Non renseigné',
      holder: record.holder || undefined,
      capacity: record.capacity || undefined,
      riskLevel,
      incidentsCount: linkedIncidents.length,
      openIncidentsCount: openInc.length,
      openIncidents: openInc.map(i => ({ id: i.id, classification: i.classification, description: i.description, assignee: i.assignee })),
      maintenances: linkedMaint.map(m => ({ reference: m.reference, date: m.date, designation: m.designation, status: m.status })),
    }
  })

  return {
    data: {
      totalMatched: filtered.length,
      assets: enriched,
    },
    summary: `Vue 360° de ${enriched.length} équipement(s) (${enriched.filter(a => a.riskLevel === 'Élevé').length} à risque élevé)`,
  }
}

// 7. get_toner_stock_status
export async function handleGetTonerStockStatus(
  session: McpSessionContext,
  args: { query?: string; onlyLowStock?: boolean; includeRecentMovements?: boolean },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const onlyLow = args.onlyLowStock ?? false
  const includeMovements = args.includeRecentMovements ?? true

  let items = ws.operationalRecords['Cartouches (stock)'].map(item => {
    const stock = Number(item.stock) || 0
    const minimumStock = Number(item.minimumStock) || 0
    const alertState = stock <= 0 ? 'Rupture' : stock <= minimumStock ? 'À commander' : 'OK'
    const recommendedOrderQty = stock <= minimumStock ? Math.max(minimumStock * 2 - stock, 2) : 0
    return {
      reference: item.reference,
      designation: item.designation,
      compatibility: item.compatibility || '',
      stock,
      minimumStock,
      status: item.status || alertState,
      alertState,
      recommendedOrderQty,
    }
  })

  if (args.query?.trim()) {
    items = items.filter(i => textMatchScore(`${i.reference} ${i.designation} ${i.compatibility}`, args.query!) > 0)
  }
  if (onlyLow) {
    items = items.filter(i => i.alertState !== 'OK')
  }

  const movements = includeMovements ? ws.tonerMovements.slice(0, 15) : []
  const totalOut = ws.tonerMovements
    .filter(m => normalizeFrench(m.movement || '') === 'sortie')
    .reduce((sum, m) => sum + (Number(m.quantity) || 0), 0)
  const totalIn = ws.tonerMovements
    .filter(m => normalizeFrench(m.movement || '') === 'entree')
    .reduce((sum, m) => sum + (Number(m.quantity) || 0), 0)

  const lowCount = items.filter(i => i.alertState !== 'OK').length
  return {
    data: {
      totalReferences: items.length,
      lowOrOutCount: lowCount,
      movementsSummary: { totalRecorded: ws.tonerMovements.length, totalUnitsIn: totalIn, totalUnitsOut: totalOut },
      items,
      recentMovements: movements,
    },
    summary: `Stock cartouches: ${items.length} réf., ${lowCount} sous seuil/rupture, ${ws.tonerMovements.length} mouvement(s)`,
  }
}

// 8. list_maintenances
export async function handleListMaintenances(
  session: McpSessionContext,
  args: { status?: string; equipment?: string; onlyUpcomingOrOverdue?: boolean; withinDays?: number },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const today = todayIsoDate()
  const withinDays = args.withinDays ?? 60
  const horizon = new Date(`${today}T12:00:00`)
  horizon.setDate(horizon.getDate() + withinDays)
  const horizonIso = horizon.toISOString().slice(0, 10)

  const list = ws.operationalRecords.Maintenances.filter(m => {
    if (args.status && !normalizeFrench(m.status || '').includes(normalizeFrench(args.status))) return false
    if (args.equipment && !normalizeFrench(`${m.reference} ${m.designation}`).includes(normalizeFrench(args.equipment))) return false
    if (args.onlyUpcomingOrOverdue) {
      if (normalizeFrench(m.status || '').includes('termin')) return false
      if (m.date && m.date > horizonIso) return false
    }
    return true
  })
    .map(m => {
      const done = normalizeFrench(m.status || '').includes('termin')
      const isOverdue = !done && Boolean(m.date && m.date < today)
      const isUpcoming = !done && Boolean(m.date && m.date >= today && m.date <= horizonIso)
      return {
        reference: m.reference,
        designation: m.designation,
        date: m.date || 'Non planifiée',
        status: m.status || 'Planifiée',
        timing: done ? 'Terminée' : isOverdue ? 'En retard' : isUpcoming ? 'À venir' : 'Planifiée',
      }
    })
    .sort((a, b) => a.date.localeCompare(b.date))

  const overdueCount = list.filter(m => m.timing === 'En retard').length
  return {
    data: {
      asOf: today,
      totalMatched: list.length,
      overdueCount,
      maintenances: list,
    },
    summary: `${list.length} maintenance(s) trouvée(s) (${overdueCount} en retard)`,
  }
}

// 9. analyze_sonatel_invoices (RBAC: admin | finance ONLY)
export async function handleAnalyzeSonatelInvoices(
  session: McpSessionContext,
  args: { category?: string; status?: string; period?: string },
): Promise<ToolExecutionResult> {
  const caps = getRoleCapabilities(session.role)
  if (!caps.canReadInvoices) {
    return {
      isError: true,
      data: {
        error: 'ACCÈS REFUSÉ (RBAC)',
        message: 'La consultation et l’analyse des factures SONATEL sont strictement réservées aux rôles finance et admin.',
        currentRole: session.role,
      },
      summary: 'Accès refusé aux factures SONATEL (rôle insuffisant)',
    }
  }

  const ws = await loadWorkspaceForSession(session)
  const invoices = ws.operationalRecords['Factures SONATEL'].filter(inv => {
    if (args.category && !normalizeFrench(inv.category || '').includes(normalizeFrench(args.category))) return false
    if (args.status && !normalizeFrench(inv.status || '').includes(normalizeFrench(args.status))) return false
    if (args.period && !normalizeFrench(`${inv.period || ''} ${inv.date || ''}`).includes(normalizeFrench(args.period))) return false
    return true
  })

  const totalAmountXof = invoices.reduce((sum, inv) => sum + (Number(inv.amount) || 0), 0)
  const byCategoryMap = new Map<string, { count: number; totalXof: number; amounts: number[] }>()
  const byPeriodMap = new Map<string, { count: number; totalXof: number }>()
  const byStatusMap = new Map<string, { count: number; totalXof: number }>()
  const duplicateKeyCount = new Map<string, string[]>()

  for (const inv of invoices) {
    const amount = Number(inv.amount) || 0
    const cat = inv.category || 'Non classée'
    const cEntry = byCategoryMap.get(cat) ?? { count: 0, totalXof: 0, amounts: [] }
    cEntry.count += 1
    cEntry.totalXof += amount
    cEntry.amounts.push(amount)
    byCategoryMap.set(cat, cEntry)

    const period = inv.period || inv.date?.slice(0, 7) || 'Non renseignée'
    const pEntry = byPeriodMap.get(period) ?? { count: 0, totalXof: 0 }
    pEntry.count += 1
    pEntry.totalXof += amount
    byPeriodMap.set(period, pEntry)

    const st = inv.status || 'Non renseigné'
    const sEntry = byStatusMap.get(st) ?? { count: 0, totalXof: 0 }
    sEntry.count += 1
    sEntry.totalXof += amount
    byStatusMap.set(st, sEntry)

    const dupKey = `${normalizeFrench(cat)}::${normalizeFrench(period)}`
    const refs = duplicateKeyCount.get(dupKey) ?? []
    refs.push(inv.reference)
    duplicateKeyCount.set(dupKey, refs)
  }

  // Anomaly detection: spikes (> 1.5x category average when category has >= 2 invoices) & potential duplicates
  const anomalies: Array<{ type: string; reference: string; detail: string }> = []
  for (const inv of invoices) {
    const amount = Number(inv.amount) || 0
    const catStats = byCategoryMap.get(inv.category || 'Non classée')
    if (catStats && catStats.count >= 2) {
      const avg = catStats.totalXof / catStats.count
      if (avg > 0 && amount > avg * 1.5) {
        anomalies.push({
          type: 'Pic de montant',
          reference: inv.reference,
          detail: `${amount.toLocaleString('fr-FR')} FCFA vs moyenne ${Math.round(avg).toLocaleString('fr-FR')} FCFA (${inv.category})`,
        })
      }
    }
  }
  for (const [key, refs] of duplicateKeyCount.entries()) {
    if (refs.length > 1) {
      anomalies.push({
        type: 'Doublon potentiel (même catégorie et période)',
        reference: refs.join(', '),
        detail: `Plusieurs factures pour ${key.replace('::', ' / ')}`,
      })
    }
  }

  const pending = invoices.filter(inv => inv.status === 'À valider')

  return {
    data: {
      totalInvoices: invoices.length,
      totalAmountXof,
      totalAmountFormatted: `${totalAmountXof.toLocaleString('fr-FR')} FCFA`,
      pendingValidationCount: pending.length,
      pendingValidationAmountXof: pending.reduce((s, inv) => s + (Number(inv.amount) || 0), 0),
      byCategory: [...byCategoryMap.entries()]
        .map(([category, stat]) => ({
          category,
          count: stat.count,
          totalXof: stat.totalXof,
          avgXof: Math.round(stat.totalXof / Math.max(1, stat.count)),
        }))
        .sort((a, b) => b.totalXof - a.totalXof),
      byPeriod: [...byPeriodMap.entries()].map(([period, stat]) => ({ period, ...stat })),
      byStatus: [...byStatusMap.entries()].map(([status, stat]) => ({ status, ...stat })),
      anomalies,
      invoices: invoices.slice(0, 25).map(inv => ({
        reference: inv.reference,
        designation: inv.designation,
        date: inv.date,
        period: inv.period,
        category: inv.category,
        amountXof: Number(inv.amount) || 0,
        status: inv.status,
      })),
    },
    summary: `Factures SONATEL: ${invoices.length} facture(s), total ${totalAmountXof.toLocaleString('fr-FR')} FCFA, ${pending.length} à valider`,
  }
}

// 10. search_personnel
export async function handleSearchPersonnel(
  session: McpSessionContext,
  args: { query?: string; department?: string; includeRelations?: boolean },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const includeRelations = args.includeRelations ?? true

  let matches = ws.personnel.filter(member => {
    if (args.department && !normalizeFrench(member.department).includes(normalizeFrench(args.department))) {
      return false
    }
    if (args.query?.trim()) {
      const hay = `${member.name} ${member.email} ${member.position} ${member.department}`
      return textMatchScore(hay, args.query) > 0
    }
    return true
  })

  const enriched = matches.slice(0, 25).map(member => {
    if (!includeRelations) return member
    const heldEquipment = ws.operationalRecords['Parc informatique']
      .filter(eq => matchesPerson(eq.holder, member))
      .map(eq => ({ reference: eq.reference, designation: eq.designation, status: eq.status }))
    const openIncidents = ws.incidents
      .filter(inc => !inc.closed && (matchesPerson(inc.reporter, member) || matchesPerson(inc.assignee, member)))
      .map(inc => ({
        id: inc.id,
        roleInIncident: matchesPerson(inc.assignee, member) ? 'Assigné' : 'Déclarant',
        classification: inc.classification,
        description: inc.description,
      }))
    return {
      ...member,
      heldEquipment,
      openIncidents,
    }
  })

  return {
    data: {
      totalDirectoryCount: ws.personnel.length,
      matchedCount: matches.length,
      personnel: enriched,
    },
    summary: `${matches.length} collaborateur(s) trouvé(s) sur ${ws.personnel.length}`,
  }
}

// 11. search_knowledge_base (Hybrid RAG: BM25 + optional Ollama Embeddings)
export async function handleSearchKnowledgeBase(
  session: McpSessionContext,
  args: { query: string; documentName?: string; topK?: number },
): Promise<ToolExecutionResult> {
  const ws = await loadWorkspaceForSession(session)
  const result = await searchKnowledgeBaseHybrid({
    documents: ws.documents,
    query: args.query,
    documentNameFilter: args.documentName,
    topK: Math.max(1, Math.min(args.topK ?? 6, 12)),
  })

  return {
    data: {
      searchMode: result.mode,
      embedModel: result.embedModel ?? null,
      totalDocuments: result.totalDocuments,
      indexedChunks: result.indexedChunks,
      hits: result.hits,
      availableDocuments: ws.documents.map(d => ({
        name: d.name,
        hasIndexedText: Boolean(d.inlineText),
        uploadedAt: d.uploadedAt,
      })),
    },
    summary: `Base documentaire (${result.mode.toUpperCase()}): ${result.hits.length} passage(s) trouvé(s) sur ${result.totalDocuments} document(s)`,
  }
}

// 12. web_search
export async function handleWebSearch(
  session: McpSessionContext,
  args: { query: string; maxResults?: number },
): Promise<ToolExecutionResult> {
  if (session.webSearchEnabled === false) {
    return {
      isError: true,
      data: {
        error: 'RECHERCHE WEB DÉSACTIVÉE',
        message: 'La recherche Web externe est désactivée pour cette session. Activez l’option « Recherche Web » dans l’interface pour consulter Internet.',
      },
      summary: 'Recherche Web désactivée par l’utilisateur',
    }
  }

  const results = await searchWeb(args.query, args.maxResults ?? 5)
  if (session.webSources) {
    for (const item of results) {
      if (!session.webSources.some(existing => existing.url === item.url)) {
        session.webSources.push({ title: item.title, url: item.url })
      }
    }
  }

  return {
    data: {
      sourceType: 'EXTERNAL_WEB',
      query: args.query,
      resultsCount: results.length,
      results,
    },
    summary: `Recherche Web: ${results.length} résultat(s) externe(s) trouvé(s)`,
  }
}

// 13. propose_incident (Guided Action Proposal — RBAC: admin | technician)
export async function handleProposeIncident(
  session: McpSessionContext,
  args: {
    description: string
    type: string
    classification?: IncidentClassification
    equipment?: string
    reporter?: string
    assignee?: string
    cause?: string
    treatments?: string
    observations?: string
  },
): Promise<ToolExecutionResult> {
  const caps = getRoleCapabilities(session.role)
  if (!caps.canProposeIncident) {
    return {
      isError: true,
      data: {
        error: 'ACCÈS REFUSÉ (RBAC)',
        message: 'La création ou proposition de fiche d’incident nécessite le rôle technicien ou administrateur.',
        currentRole: session.role,
      },
      summary: 'Proposition d’incident refusée (rôle insuffisant)',
    }
  }

  const ws = await loadWorkspaceForSession(session)
  const year = new Date().getFullYear()
  const nextId = nextSequentialCode(`INC-${year}-`, ws.incidents.map(i => i.id), 4)

  // Match known equipment if a partial label was provided
  let resolvedEquipment = (args.equipment ?? '').trim()
  if (resolvedEquipment) {
    const allAssets = [
      ...ws.operationalRecords['Parc informatique'],
      ...ws.operationalRecords.Climatisation,
    ]
    const match = allAssets.find(asset => {
      const hay = normalizeFrench(`${asset.reference} ${asset.designation}`)
      return hay.includes(normalizeFrench(resolvedEquipment)) || normalizeFrench(resolvedEquipment).includes(normalizeFrench(asset.reference))
    })
    if (match) {
      resolvedEquipment = `${match.reference} — ${match.designation}`
    }
  }

  // Suggest assignee from historical incidents of same type if not supplied
  let resolvedAssignee = (args.assignee ?? '').trim()
  if (!resolvedAssignee) {
    const sameType = ws.incidents.filter(i => normalizeFrench(i.type) === normalizeFrench(args.type) && i.assignee)
    const counts = new Map<string, number>()
    for (const inc of sameType) {
      counts.set(inc.assignee, (counts.get(inc.assignee) ?? 0) + 1)
    }
    resolvedAssignee = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Service informatique'
  }

  const incident: Incident = {
    id: nextId,
    reportedAt: nowLocalDateTime(),
    reporter: (args.reporter ?? session.userDisplayName ?? 'Utilisateur AGETIP').trim(),
    classification: args.classification ?? 'Majeur',
    type: args.type.trim() || 'Autre',
    equipment: resolvedEquipment || 'À préciser',
    description: args.description.trim(),
    cause: (args.cause ?? '').trim(),
    recordedBy: session.userDisplayName || 'Assistant AGETIP (MCP)',
    assignee: resolvedAssignee,
    takenAt: '',
    treatments: (args.treatments ?? '').trim(),
    closed: false,
    closedAt: '',
    observations: (args.observations ?? '').trim(),
  }

  const proposal: ActionProposal = {
    id: randomUUID(),
    kind: 'create_incident',
    title: `Créer la fiche d’incident ${incident.id}`,
    summary: `${incident.classification} · ${incident.type} · ${incident.equipment}`,
    reason: incident.description,
    incident,
  }

  session.proposals?.push(proposal)

  return {
    data: {
      status: 'PROPOSAL_CREATED_AWAITING_USER_CONFIRMATION',
      proposal,
      note: 'Aucune écriture automatique n’a été effectuée. L’utilisateur doit valider cette proposition dans l’interface.',
    },
    summary: `Brouillon d’incident ${incident.id} préparé pour validation`,
  }
}

// 14. propose_maintenance (Guided Action Proposal — RBAC: admin | technician)
export async function handleProposeMaintenance(
  session: McpSessionContext,
  args: {
    designation: string
    date?: string
    status?: string
    reason?: string
  },
): Promise<ToolExecutionResult> {
  const caps = getRoleCapabilities(session.role)
  if (!caps.canProposeMaintenance) {
    return {
      isError: true,
      data: {
        error: 'ACCÈS REFUSÉ (RBAC)',
        message: 'La planification de maintenance nécessite le rôle technicien ou administrateur.',
        currentRole: session.role,
      },
      summary: 'Proposition de maintenance refusée (rôle insuffisant)',
    }
  }

  const ws = await loadWorkspaceForSession(session)
  const year = new Date().getFullYear()
  const nextRef = nextSequentialCode(
    `MAI-${year}-`,
    ws.operationalRecords.Maintenances.map(m => m.reference),
    3,
  )

  const defaultDate = new Date()
  defaultDate.setDate(defaultDate.getDate() + 3)
  const scheduledDate = args.date?.trim() || defaultDate.toISOString().slice(0, 10)

  const record: EditableRecord = {
    reference: nextRef,
    designation: args.designation.trim(),
    date: scheduledDate,
    status: args.status?.trim() || 'Planifiée',
  }

  const proposal: ActionProposal = {
    id: randomUUID(),
    kind: 'create_maintenance',
    title: `Planifier la maintenance ${record.reference}`,
    summary: `${record.designation} · Prévue le ${record.date}`,
    reason: args.reason?.trim() || 'Intervention préventive / corrective recommandée par l’assistant.',
    record,
  }

  session.proposals?.push(proposal)

  return {
    data: {
      status: 'PROPOSAL_CREATED_AWAITING_USER_CONFIRMATION',
      proposal,
      note: 'Aucune écriture automatique n’a été effectuée. L’utilisateur doit valider cette proposition.',
    },
    summary: `Proposition de maintenance ${record.reference} préparée pour validation`,
  }
}

// 15. propose_toner_movement (Guided Action Proposal — RBAC: admin | technician)
export async function handleProposeTonerMovement(
  session: McpSessionContext,
  args: {
    tonerQuery: string
    movement: 'Entrée' | 'Sortie' | 'Ajustement'
    quantity: number
    reason: string
    date?: string
  },
): Promise<ToolExecutionResult> {
  const caps = getRoleCapabilities(session.role)
  if (!caps.canProposeTonerMovement) {
    return {
      isError: true,
      data: {
        error: 'ACCÈS REFUSÉ (RBAC)',
        message: 'L’enregistrement d’un mouvement de stock nécessite le rôle technicien ou administrateur.',
        currentRole: session.role,
      },
      summary: 'Proposition de mouvement refusée (rôle insuffisant)',
    }
  }

  const ws = await loadWorkspaceForSession(session)
  const year = new Date().getFullYear()
  const nextRef = nextSequentialCode(
    `MVT-${year}-`,
    ws.tonerMovements.map(m => m.reference),
    3,
  )

  const matchedToner = ws.operationalRecords['Cartouches (stock)'].find(t =>
    textMatchScore(`${t.reference} ${t.designation} ${t.compatibility}`, args.tonerQuery) > 0,
  )

  const qty = Math.max(1, Math.round(args.quantity))
  const label = matchedToner ? `${matchedToner.reference} — ${matchedToner.designation}` : args.tonerQuery.trim()
  const record: EditableRecord = {
    reference: nextRef,
    designation: `${args.movement} — ${label}`,
    movement: args.movement,
    reason: args.reason.trim(),
    quantity: String(qty),
    date: args.date?.trim() || todayIsoDate(),
  }

  const projectedStock = matchedToner
    ? args.movement === 'Entrée'
      ? (Number(matchedToner.stock) || 0) + qty
      : args.movement === 'Sortie'
        ? Math.max(0, (Number(matchedToner.stock) || 0) - qty)
        : qty
    : null

  const proposal: ActionProposal = {
    id: randomUUID(),
    kind: 'create_toner_movement',
    title: `Enregistrer le mouvement ${record.reference}`,
    summary: `${args.movement} x${qty} · ${label}${projectedStock !== null ? ` (stock projeté: ${projectedStock})` : ''}`,
    reason: args.reason.trim(),
    record,
  }

  session.proposals?.push(proposal)

  return {
    data: {
      status: 'PROPOSAL_CREATED_AWAITING_USER_CONFIRMATION',
      matchedToner: matchedToner ?? null,
      projectedStock,
      proposal,
      note: 'Aucune écriture automatique n’a été effectuée. L’utilisateur doit valider cette proposition.',
    },
    summary: `Proposition de mouvement ${record.reference} (${args.movement} x${qty}) préparée`,
  }
}
