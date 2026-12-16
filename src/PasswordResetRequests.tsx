import { useEffect, useState } from 'react'
import { sendPasswordResetEmail } from 'firebase/auth'
import { Check, Clock3, KeyRound, X } from 'lucide-react'
import { auth } from './lib/firebase'
import {
  loadPendingPasswordResetRequests,
  reviewPasswordResetRequest,
  subscribePendingPasswordResetRequests,
  type PasswordResetRequestRecord,
} from './lib/firebaseData'

export default function PasswordResetRequests() {
  const [requests, setRequests] = useState<PasswordResetRequestRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!auth) {
      setLoading(false)
      return
    }
    let active = true
    const unsubscribe = subscribePendingPasswordResetRequests(
      loaded => {
        if (!active) return
        setRequests(loaded)
        setError('')
        setLoading(false)
      },
      loadError => {
        console.error('Impossible de charger les demandes de réinitialisation.', loadError)
        void loadPendingPasswordResetRequests()
          .then(loaded => {
            if (!active) return
            setRequests(loaded)
            setError('')
          })
          .catch(() => {
            if (active) setError('Impossible de charger les demandes. Vérifiez les règles Firestore et vos droits administratrice.')
          })
          .finally(() => {
            if (active) setLoading(false)
          })
      },
    )
    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  async function reviewRequest(request: PasswordResetRequestRecord, approved: boolean) {
    if (!auth || busyId) return
    setBusyId(request.id)
    setError('')
    setNotice('')
    try {
      const user = auth.currentUser
      if (!user) throw new Error('La session administratrice a expiré. Reconnectez-vous.')

      if (approved) {
        await sendPasswordResetEmail(auth, request.email, {
          url: window.location.origin,
        })
      }

      await reviewPasswordResetRequest(request.id, approved, user.uid)
      setNotice(approved
        ? `Lien de réinitialisation envoyé à ${request.email}.`
        : `Demande de ${request.email} refusée.`)
    } catch (reviewError) {
      console.error('Impossible de traiter la demande de réinitialisation.', reviewError)
      setError(reviewError instanceof Error
        ? reviewError.message
        : 'Impossible de traiter la demande. Vérifiez vos droits et réessayez.')
    } finally {
      setBusyId(null)
    }
  }

  return <section className="panel reset-requests-panel">
    <div className="panel-heading"><div><h2>Demandes de réinitialisation de mot de passe</h2><p>Synchronisé en temps réel · un lien Firebase est envoyé uniquement après votre approbation.</p></div><span className="reset-count">{requests.length}</span></div>
    {error && <p className="reset-feedback error" role="alert">{error}</p>}
    {notice && <p className="reset-feedback success" role="status">{notice}</p>}
    {loading ? <div className="empty-state">Chargement des demandes…</div>
      : requests.length ? <div className="reset-request-list">{requests.map(request => <article className="reset-request" key={request.id}>
        <div className="reset-request-info"><span className="reset-request-icon"><KeyRound size={15}/></span><div><strong>{request.email}</strong><small><Clock3 size={12}/>{new Date(request.requested_at).toLocaleString('fr-FR')}</small></div></div>
        <div className="reset-request-actions">
          <button className="button light small-button" disabled={busyId !== null} onClick={() => { void reviewRequest(request, false) }}><X size={13}/>Refuser</button>
          <button className="button primary small-button" disabled={busyId !== null} onClick={() => { void reviewRequest(request, true) }}><Check size={13}/>{busyId === request.id ? 'Envoi…' : 'Approuver'}</button>
        </div>
      </article>)}</div>
        : <div className="reset-request-empty"><Check size={17}/><span>Aucune demande de réinitialisation en attente.</span></div>}
  </section>
}
