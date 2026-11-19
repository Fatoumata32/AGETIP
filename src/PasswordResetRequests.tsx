import { useCallback, useEffect, useState } from 'react'
import { Check, Clock3, KeyRound, X } from 'lucide-react'
import { supabase } from './lib/supabase'

type ResetRequest = {
  id: string
  email: string
  requested_at: string
}

export default function PasswordResetRequests() {
  const [requests, setRequests] = useState<ResetRequest[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    if (!supabase) return
    const { data, error: loadError } = await supabase
      .from('password_reset_requests')
      .select('id, email, requested_at')
      .eq('status', 'pending')
      .order('requested_at', { ascending: true })

    if (loadError) throw loadError
    setRequests((data ?? []) as ResetRequest[])
  }, [])

  useEffect(() => {
    let active = true
    const load = async () => {
      try {
        await refresh()
      } catch (loadError) {
        console.error('Impossible de charger les demandes de réinitialisation.', loadError)
        if (active) setError('Impossible de charger les demandes. Vérifiez la migration et les droits Supabase.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [refresh])

  async function reviewRequest(request: ResetRequest, approved: boolean) {
    if (!supabase || busyId) return
    setBusyId(request.id)
    setError('')
    setNotice('')
    try {
      if (approved) {
        const { error: emailError } = await supabase.auth.resetPasswordForEmail(request.email, {
          redirectTo: window.location.origin,
        })
        if (emailError) throw emailError
      }

      const { data: { user }, error: userError } = await supabase.auth.getUser()
      if (userError) throw userError
      if (!user) throw new Error('La session administratrice a expiré. Reconnectez-vous.')

      const { error: updateError } = await supabase
        .from('password_reset_requests')
        .update({
          status: approved ? 'approved' : 'rejected',
          reviewed_at: new Date().toISOString(),
          reviewed_by: user.id,
        })
        .eq('id', request.id)
        .eq('status', 'pending')

      if (updateError) throw updateError
      await refresh()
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
    <div className="panel-heading"><div><h2>Réinitialisations en attente</h2><p>Un lien est envoyé uniquement après approbation.</p></div><span className="reset-count">{requests.length}</span></div>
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
        : <div className="reset-request-empty"><Check size={17}/><span>Aucune demande en attente.</span></div>}
  </section>
}
