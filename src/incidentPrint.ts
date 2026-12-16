import type { Incident } from './types'

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character)
}

function formatDateTime(raw: string) {
  if (!raw) return '—'
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return raw.replace('T', ' ')
  return parsed.toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
  })
}

export function printIncidentSheet(incident: Incident) {
  const page = window.open('', '_blank')
  if (!page) throw new Error('La fenêtre d’impression a été bloquée par le navigateur.')
  page.opener = null

  const fields: Array<{ label: string; value: string; rectangle?: boolean; tall?: boolean }> = [
    { label: 'Nom et Prénom de la personne qui a signalé l’incident', value: incident.reporter },
    { label: 'Date et heure de signalisation de l’incident', value: formatDateTime(incident.reportedAt) },
    { label: 'Numéro d’identification assigné à l’incident', value: incident.id },
    { label: 'Niveau de classification de l’incident', value: incident.classification },
    { label: 'Type', value: incident.equipment ? `${incident.type} — ${incident.equipment}` : incident.type },
    { label: 'Descriptif de l’incident', value: incident.description, rectangle: true },
    { label: 'Cause', value: incident.cause, rectangle: true },
    { label: 'Responsable de l’enregistrement', value: incident.recordedBy },
    { label: 'Responsable de la prise en charge', value: incident.assignee },
    { label: 'Date et heure de la prise en charge de l’incident', value: formatDateTime(incident.takenAt) },
    { label: 'Traitements appliqués pour la résolution de l’incident', value: incident.treatments, rectangle: true, tall: true },
    { label: 'Clôture de la prise en charge de l’incident', value: incident.closed ? 'Oui' : 'Non' },
    { label: 'Date et heure de la clôture', value: incident.closed ? formatDateTime(incident.closedAt) : '—' },
    { label: 'Observations', value: incident.observations, rectangle: true },
  ]

  const content = fields.map(field =>
    field.rectangle
      ? `<div class="rect-field"><strong>${escapeHtml(field.label)} :</strong><div class="rect-box ${field.tall ? 'tall' : ''}">${escapeHtml(field.value || '—')}</div></div>`
      : `<div class="inline-field"><strong>${escapeHtml(field.label)} :</strong><span>${escapeHtml(field.value || '—')}</span></div>`,
  ).join('')

  const signatures = [
    'Personne qui a déclaré l’incident',
    'Responsable de l’enregistrement',
    'Responsable de la prise en charge',
  ].map(label => `<div><span>${escapeHtml(label)}</span><i></i></div>`).join('')

  page.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(incident.id)} — Fiche d’enregistrement d’un incident</title>
    <style>
      @page { size: A4; margin: 16mm 18mm; }
      * { box-sizing: border-box; }
      body { color: #161d24; font: 11pt "Times New Roman", Times, serif; line-height: 1.45; margin: 0; }
      header { border-bottom: 1.5px solid #01592e; margin-bottom: 16px; padding-bottom: 8px; text-align: center; }
      header small { color: #01592e; display: block; font: bold 8.5pt Arial, sans-serif; letter-spacing: .8px; margin-bottom: 4px; }
      h1 { color: #111; font-size: 15pt; font-weight: bold; margin: 0; }
      .inline-field { align-items: baseline; break-inside: avoid; display: flex; gap: 8px; margin: 7px 0; }
      .inline-field strong { flex: 0 0 auto; font-weight: bold; }
      .inline-field span { border-bottom: 1px dotted #9aa6b2; flex: 1; min-height: 18px; padding: 0 4px; }
      .rect-field { break-inside: avoid; margin: 10px 0 12px; }
      .rect-field strong { display: block; font-weight: bold; margin-bottom: 5px; }
      .rect-box { border: 1.25px solid #1d2731; min-height: 62px; padding: 7px 10px; white-space: pre-wrap; width: 100%; }
      .rect-box.tall { min-height: 92px; }
      h2 { font-size: 11pt; font-weight: bold; margin: 18px 0 10px; }
      .signatures { display: grid; gap: 18px; grid-template-columns: repeat(3, 1fr); }
      .signatures span { display: block; font-size: 10pt; font-weight: bold; min-height: 28px; }
      .signatures i { border: 1px dashed #b9c4cf; display: block; height: 52px; margin-top: 6px; }
      @media screen { body { margin: 20px auto; max-width: 780px; padding: 26px 35px; } }
    </style></head><body><header><small>AGETIP · INFORMATIQUE &amp; TECHNIQUE · EN/145/02</small><h1>Fiche d’enregistrement d’un incident</h1></header>
    ${content}<h2>Ont signé :</h2><div class="signatures">${signatures}</div>
    <script>window.addEventListener('load', () => window.print())</script></body></html>`)
  page.document.close()
}
