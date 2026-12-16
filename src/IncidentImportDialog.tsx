import { useMemo, useState, type ChangeEvent, type DragEvent } from 'react'
import { AlertTriangle, Check, CloudUpload, FileText, Trash2, X } from 'lucide-react'
import { incidentTypes, type Incident } from './types'
import { parseIncidentFile, type IncidentImportCandidate } from './incidentImport'

type Props = {
  existingIncidents: Incident[]
  onClose: () => void
  onConfirm: (candidates: IncidentImportCandidate[]) => void
}

export default function IncidentImportDialog({ existingIncidents, onClose, onConfirm }: Props) {
  const [candidates, setCandidates] = useState<IncidentImportCandidate[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [dragActive, setDragActive] = useState(false)

  const duplicateInfo = useMemo(() => {
    const seen = new Set<string>()
    return candidates.map(candidate => {
      const idKey = candidate.incident.id.trim().toLocaleLowerCase('fr-FR')
      const duplicateInSelection = Boolean(idKey && seen.has(idKey))
      if (idKey) seen.add(idKey)
      const existing = idKey
        ? existingIncidents.find(item => item.id.trim().toLocaleLowerCase('fr-FR') === idKey)
        : undefined
      return { duplicateInSelection, existing }
    })
  }, [candidates, existingIncidents])

  const importable = candidates.filter((candidate, index) => {
    const inc = candidate.incident
    const valid = Boolean(inc.id.trim() && inc.reportedAt.trim() && inc.reporter.trim() && inc.description.trim())
    return valid &&
      !duplicateInfo[index].duplicateInSelection &&
      (!duplicateInfo[index].existing || candidate.replaceExisting)
  })

  async function processFiles(files: File[]) {
    if (!files.length) return
    setLoading(true)
    const nextCandidates: IncidentImportCandidate[] = []
    const nextWarnings: string[] = []
    const nextErrors: string[] = []

    for (const file of files) {
      try {
        const result = await parseIncidentFile(file)
        nextCandidates.push(...result.candidates.map((item, idx) => ({
          ...item,
          key: `${file.name}-${Date.now()}-${idx}`,
          replaceExisting: false,
        })))
        nextWarnings.push(...result.warnings)
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Erreur de lecture inconnue.'
        nextErrors.push(`${file.name} : ${detail}`)
        console.error(`Impossible de lire la fiche incident ${file.name}.`, error)
      }
    }

    setCandidates(current => [...current, ...nextCandidates])
    setWarnings(current => [...current, ...nextWarnings])
    setErrors(current => [...current, ...nextErrors])
    setLoading(false)
  }

  function onFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    void processFiles(files)
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    setDragActive(false)
    const files = Array.from(event.dataTransfer.files ?? [])
    void processFiles(files)
  }

  function updateIncidentField<K extends keyof Incident>(key: string, field: K, value: Incident[K]) {
    setCandidates(current => current.map(item =>
      item.key === key ? { ...item, incident: { ...item.incident, [field]: value } } : item,
    ))
  }

  function toggleReplace(key: string, replaceExisting: boolean) {
    setCandidates(current => current.map(item => item.key === key ? { ...item, replaceExisting } : item))
  }

  return (
    <div className="modal-overlay invoice-import-overlay" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <section className="invoice-import-modal incident-import-modal" role="dialog" aria-modal="true" aria-labelledby="incident-import-title">
        <header className="invoice-import-heading">
          <div className="invoice-import-icon"><CloudUpload size={19} /></div>
          <div>
            <h2 id="incident-import-title">Importer des fiches d’incidents</h2>
            <p>Fiches Word officielles (EN/145/02 avec rectangles) ou tableaux Excel/CSV</p>
          </div>
          <button className="icon-button" onClick={onClose} aria-label="Fermer l’import"><X size={18} /></button>
        </header>

        <div className="invoice-import-body">
          <div
            className={`import-dropzone ${dragActive ? 'is-dragging' : ''}`}
            onDragOver={event => { event.preventDefault(); setDragActive(true) }}
            onDragLeave={() => setDragActive(false)}
            onDrop={onDrop}
          >
            <CloudUpload size={22} />
            <div>
              <strong>Glissez-déposez vos fiches existantes ici</strong>
              <p>Formats acceptés : Word (`.docx`, `.doc`) au format Fiche d’enregistrement d’un incident et Excel/CSV (`.xlsx`, `.xls`, `.csv`). Les rectangles sont lus et modifiables avant validation.</p>
            </div>
            <label className={`button primary ${loading ? 'disabled-button' : ''}`}>
              <CloudUpload size={15} />{loading ? 'Lecture en cours…' : 'Choisir des fichiers'}
              <input type="file" multiple accept=".docx,.doc,.xlsx,.xls,.csv" disabled={loading} onChange={onFileInputChange} />
            </label>
          </div>

          {warnings.length > 0 && (
            <div className="import-message warning-message">
              <AlertTriangle size={16} />
              <div><strong>À vérifier avant validation</strong>{warnings.map((w, i) => <p key={`${w}-${i}`}>{w}</p>)}</div>
            </div>
          )}
          {errors.length > 0 && (
            <div className="import-message error-message">
              <AlertTriangle size={16} />
              <div><strong>Fichiers non lus</strong>{errors.map((e, i) => <p key={`${e}-${i}`}>{e}</p>)}</div>
            </div>
          )}

          {candidates.length === 0 ? (
            <div className="invoice-import-empty">
              <FileText size={24} />
              <strong>Aucune fiche d’incident dans l’aperçu</strong>
              <span>Sélectionnez une ou plusieurs fiches Word (EN/145/02) ou un classeur Excel d’incidents.</span>
            </div>
          ) : (
            <div className="invoice-import-list">
              <div className="invoice-import-list-title">
                <strong>Aperçu au format officiel — vérifiez et complétez les rectangles</strong>
                <span>{candidates.length} fiche(s) détectée(s)</span>
              </div>
              {candidates.map((candidate, index) => {
                const { duplicateInSelection, existing } = duplicateInfo[index]
                const inc = candidate.incident
                const missingRequired = !inc.id.trim() || !inc.reporter.trim() || !inc.description.trim() || !inc.reportedAt.trim()
                return (
                  <article className={`invoice-import-row incident-import-card ${duplicateInSelection || missingRequired ? 'has-duplicate' : ''}`} key={candidate.key}>
                    <div className="invoice-import-row-top">
                      <strong>{candidate.sourceSheet ? `${candidate.sourceSheet} · ` : ''}{candidate.sourceFile}</strong>
                      <button className="icon-button" onClick={() => setCandidates(current => current.filter(i => i.key !== candidate.key))} aria-label="Retirer cette fiche"><Trash2 size={15} /></button>
                    </div>

                    <div className="official-sheet-preview">
                      <div className="official-inline-grid">
                        <label>Nom et Prénom (signalé par)<b> *</b><input value={inc.reporter} onChange={e => updateIncidentField(candidate.key, 'reporter', e.target.value)} placeholder="Nom et Prénom" /></label>
                        <label>Date et heure de signalisation<b> *</b><input type="datetime-local" value={inc.reportedAt} onChange={e => updateIncidentField(candidate.key, 'reportedAt', e.target.value)} /></label>
                        <label>N° d’identification<b> *</b><input value={inc.id} onChange={e => updateIncidentField(candidate.key, 'id', e.target.value)} /></label>
                        <label>Niveau de classification<select value={inc.classification} onChange={e => updateIncidentField(candidate.key, 'classification', e.target.value as Incident['classification'])}><option>Mineur</option><option>Majeur</option><option>Critique</option></select></label>
                        <label>Type<select value={inc.type} onChange={e => updateIncidentField(candidate.key, 'type', e.target.value)}>{incidentTypes.map(t => <option key={t}>{t}</option>)}</select></label>
                        <label>Équipement concerné<input value={inc.equipment} onChange={e => updateIncidentField(candidate.key, 'equipment', e.target.value)} placeholder="Optionnel" /></label>
                      </div>

                      <label className="official-rect-field">
                        <span>Descriptif de l’incident :<b> *</b></span>
                        <textarea rows={2} value={inc.description} onChange={e => updateIncidentField(candidate.key, 'description', e.target.value)} placeholder="Saisir ou vérifier le descriptif dans ce rectangle…" />
                      </label>

                      <label className="official-rect-field">
                        <span>Cause :</span>
                        <textarea rows={2} value={inc.cause} onChange={e => updateIncidentField(candidate.key, 'cause', e.target.value)} placeholder="Cause identifiée…" />
                      </label>

                      <div className="official-inline-grid">
                        <label>Responsable de l’enregistrement<input value={inc.recordedBy} onChange={e => updateIncidentField(candidate.key, 'recordedBy', e.target.value)} /></label>
                        <label>Responsable de la prise en charge<input value={inc.assignee} onChange={e => updateIncidentField(candidate.key, 'assignee', e.target.value)} /></label>
                        <label>Date et heure de prise en charge<input type="datetime-local" value={inc.takenAt} onChange={e => updateIncidentField(candidate.key, 'takenAt', e.target.value)} /></label>
                      </div>

                      <label className="official-rect-field">
                        <span>Traitements appliqués pour la résolution de l’incident :</span>
                        <textarea rows={2} value={inc.treatments} onChange={e => updateIncidentField(candidate.key, 'treatments', e.target.value)} placeholder="Actions et traitements appliqués…" />
                      </label>

                      <div className="official-inline-grid">
                        <label className="checkbox-inline"><input type="checkbox" checked={inc.closed} onChange={e => updateIncidentField(candidate.key, 'closed', e.target.checked)} />Clôture de la prise en charge</label>
                        {inc.closed && <label>Date et heure de la clôture<input type="datetime-local" value={inc.closedAt} onChange={e => updateIncidentField(candidate.key, 'closedAt', e.target.value)} /></label>}
                      </div>

                      <label className="official-rect-field">
                        <span>Observations :</span>
                        <textarea rows={2} value={inc.observations} onChange={e => updateIncidentField(candidate.key, 'observations', e.target.value)} placeholder="Observations éventuelles…" />
                      </label>
                    </div>

                    <div className="invoice-import-row-meta">
                      {missingRequired && <strong className="duplicate-label">Complétez les champs obligatoires (*)</strong>}
                      {existing && (
                        <label className="replace-existing">
                          <input type="checkbox" checked={candidate.replaceExisting} onChange={e => toggleReplace(candidate.key, e.target.checked)} />
                          Mettre à jour la fiche existante ({existing.id})
                        </label>
                      )}
                      {duplicateInSelection && <strong className="duplicate-label">Doublon d’identifiant dans cette sélection</strong>}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </div>

        <footer className="invoice-import-footer">
          <span><Check size={14} />{importable.length} fiche(s) prête(s) à enregistrer</span>
          <button className="button light" onClick={onClose}>Annuler</button>
          <button className="button primary" disabled={loading || importable.length === 0} onClick={() => onConfirm(importable)}>Confirmer l’import</button>
        </footer>
      </section>
    </div>
  )
}
