import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle, Boxes, ChevronRight, FileChartColumn, FileText, Monitor,
  Plus, Search, Snowflake, Sparkles, Upload, UsersRound, Wrench, X,
} from 'lucide-react'
import type { Incident, ModuleName } from './types'
import type { EditableRecord, PersonnelRecord } from './lib/firebaseData'

type SearchItem = {
  id: string
  category: string
  title: string
  subtitle: string
  badge?: string
  icon: typeof Search
  onSelect: () => void
}

type Props = {
  open: boolean
  onClose: () => void
  incidents: Incident[]
  operationalRecords: Record<ModuleName, EditableRecord[]>
  personnel: PersonnelRecord[]
  onOpenIncident: (incident: Incident) => void
  onCreateIncident: () => void
  onOpenRecord: (module: ModuleName, record: EditableRecord) => void
  onCreateMaintenance: () => void
  onImportInvoices: () => void
  onNavigate: (section: string, filterQuery?: string) => void
}

export default function CommandPalette({
  open,
  onClose,
  incidents,
  operationalRecords,
  personnel,
  onOpenIncident,
  onCreateIncident,
  onOpenRecord,
  onCreateMaintenance,
  onImportInvoices,
  onNavigate,
}: Props) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!open) {
      setQuery('')
      setActiveIndex(0)
      return
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 20)
    return () => window.clearTimeout(timer)
  }, [open])

  const quickActions = useMemo<SearchItem[]>(() => [
    {
      id: 'act-new-incident',
      category: 'Actions rapides',
      title: 'Déclarer un nouvel incident',
      subtitle: 'Ouvrir la fiche officielle EN/145/02',
      icon: Plus,
      onSelect: () => { onClose(); onCreateIncident() },
    },
    {
      id: 'act-import-invoices',
      category: 'Actions rapides',
      title: 'Importer des factures SONATEL',
      subtitle: 'Excel (.xlsx, .xls, .csv) ou Word (.docx)',
      icon: Upload,
      onSelect: () => { onClose(); onImportInvoices() },
    },
    {
      id: 'act-new-maintenance',
      category: 'Actions rapides',
      title: 'Planifier une maintenance',
      subtitle: 'Ajouter une échéance au calendrier',
      icon: Wrench,
      onSelect: () => { onClose(); onCreateMaintenance() },
    },
    {
      id: 'act-reports',
      category: 'Actions rapides',
      title: 'Générer un rapport',
      subtitle: 'PDF, Word, Excel, PowerPoint ou image',
      icon: FileChartColumn,
      onSelect: () => { onClose(); onNavigate('Rapports') },
    },
    {
      id: 'act-assistant',
      category: 'Actions rapides',
      title: 'Interroger l’Assistant IA AGETIP',
      subtitle: 'Questions sur les procédures et les données en direct',
      icon: Sparkles,
      onSelect: () => { onClose(); onNavigate('Assistant IA') },
    },
  ], [onClose, onCreateIncident, onCreateMaintenance, onImportInvoices, onNavigate])

  const results = useMemo<SearchItem[]>(() => {
    const q = query.trim().toLocaleLowerCase('fr-FR')
    if (!q) return quickActions

    const items: SearchItem[] = []

    for (const action of quickActions) {
      if (`${action.title} ${action.subtitle}`.toLocaleLowerCase('fr-FR').includes(q)) {
        items.push(action)
      }
    }

    for (const incident of incidents) {
      const hay = `${incident.id} ${incident.description} ${incident.reporter} ${incident.equipment} ${incident.type} ${incident.assignee}`.toLocaleLowerCase('fr-FR')
      if (hay.includes(q)) {
        items.push({
          id: `inc-${incident.id}`,
          category: 'Incidents',
          title: `${incident.id} — ${incident.description}`,
          subtitle: `${incident.equipment || incident.type} · ${incident.reporter}`,
          badge: incident.closed ? 'Clôturé' : incident.classification,
          icon: AlertTriangle,
          onSelect: () => { onClose(); onNavigate('Incidents'); onOpenIncident(incident) },
        })
      }
    }

    const moduleIcons: Record<Exclude<ModuleName, 'Incidents'>, typeof FileText> = {
      'Factures SONATEL': FileText,
      'Cartouches (stock)': Boxes,
      'Parc informatique': Monitor,
      Climatisation: Snowflake,
      Maintenances: Wrench,
    }

    for (const moduleName of Object.keys(moduleIcons) as Array<Exclude<ModuleName, 'Incidents'>>) {
      for (const record of operationalRecords[moduleName]) {
        const hay = Object.values(record).join(' ').toLocaleLowerCase('fr-FR')
        if (hay.includes(q)) {
          items.push({
            id: `${moduleName}-${record.reference}`,
            category: moduleName,
            title: `${record.reference} — ${record.designation}`,
            subtitle: record.holder || record.period || record.compatibility || record.capacity || record.date || moduleName,
            badge: record.status,
            icon: moduleIcons[moduleName],
            onSelect: () => { onClose(); onNavigate(moduleName, record.reference); onOpenRecord(moduleName, record) },
          })
        }
      }
    }

    for (const person of personnel) {
      const hay = `${person.name} ${person.email} ${person.position} ${person.department}`.toLocaleLowerCase('fr-FR')
      if (hay.includes(q)) {
        items.push({
          id: `person-${person.id}`,
          category: 'Personnel',
          title: person.name,
          subtitle: `${person.position || 'Collaborateur'} · ${person.department || person.email}`,
          badge: 'Personnel',
          icon: UsersRound,
          onSelect: () => { onClose(); onNavigate('Personnel', person.name) },
        })
      }
    }

    return items.slice(0, 14)
  }, [incidents, onClose, onNavigate, onOpenIncident, onOpenRecord, operationalRecords, personnel, query, quickActions])

  useEffect(() => {
    setActiveIndex(0)
  }, [query, open])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex(current => results.length ? (current + 1) % results.length : 0)
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex(current => results.length ? (current - 1 + results.length) % results.length : 0)
      } else if (event.key === 'Enter' && results[activeIndex]) {
        event.preventDefault()
        results[activeIndex].onSelect()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [activeIndex, onClose, open, results])

  if (!open) return null

  return (
    <div className="modal-overlay command-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <section className="command-palette" role="dialog" aria-modal="true" aria-label="Recherche globale et actions rapides">
        <div className="command-input-row">
          <Search size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="Rechercher un incident, un équipement, une facture, un collègue ou une action…"
          />
          {query && (
            <button type="button" className="icon-button" onClick={() => setQuery('')} aria-label="Effacer">
              <X size={15} />
            </button>
          )}
          <kbd className="command-kbd">Échap</kbd>
        </div>

        <div className="command-results">
          {results.length ? results.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className={`command-item ${index === activeIndex ? 'is-active' : ''}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={item.onSelect}
            >
              <span className="command-item-icon"><item.icon size={15} /></span>
              <span className="command-item-copy">
                <strong>{item.title}</strong>
                <small>{item.category} · {item.subtitle}</small>
              </span>
              {item.badge && <span className="command-item-badge">{item.badge}</span>}
              <ChevronRight size={14} />
            </button>
          )) : (
            <div className="command-empty">
              <Search size={20} />
              <strong>Aucun résultat pour « {query} »</strong>
              <span>Essayez une référence (ex. INV-023, INC-2026), un nom ou un module.</span>
            </div>
          )}
        </div>

        <div className="command-footer">
          <span><kbd>↑</kbd><kbd>↓</kbd> naviguer</span>
          <span><kbd>Entrée</kbd> ouvrir</span>
          <span>Recherche unifiée sur tous les modules AGETIP</span>
        </div>
      </section>
    </div>
  )
}
