import { useCallback, useEffect, useState } from 'react'
import { ShieldCheck, UsersRound } from 'lucide-react'
import {
  loadAllUserProfiles,
  updateUserProfileRole,
  type UserProfileRecord,
  type UserRole,
} from './lib/firebaseData'

const roleOptions: Array<{ value: UserRole; label: string }> = [
  { value: 'admin', label: 'Administrateur' },
  { value: 'technician', label: 'Technicien' },
  { value: 'finance', label: 'Finance' },
  { value: 'reader', label: 'Lecture seule' },
]

export default function UserRoleManager({ currentUserId }: { currentUserId: string }) {
  const [profiles, setProfiles] = useState<UserProfileRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const loaded = await loadAllUserProfiles()
    setProfiles(loaded)
  }, [])

  useEffect(() => {
    let active = true
    void refresh()
      .catch(loadError => {
        console.error('Impossible de charger les comptes Firebase.', loadError)
        if (active) setError('Impossible de charger la liste des comptes. Vérifiez les règles Firestore.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [refresh])

  async function changeRole(profile: UserProfileRecord, nextRole: UserRole) {
    if (busyId || profile.role === nextRole) return
    setBusyId(profile.id)
    setError('')
    setNotice('')
    try {
      await updateUserProfileRole(profile.id, nextRole)
      setProfiles(current => current.map(item => item.id === profile.id ? { ...item, role: nextRole } : item))
      const label = roleOptions.find(option => option.value === nextRole)?.label ?? nextRole
      setNotice(`Rôle de ${profile.display_name || profile.email} mis à jour : ${label}.`)
    } catch (saveError) {
      console.error('Impossible de modifier le rôle.', saveError)
      setError('Impossible de modifier le rôle de cet utilisateur.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="panel reset-requests-panel">
      <div className="panel-heading">
        <div>
          <h2>Comptes et rôles Firebase</h2>
          <p>Attribuez les droits d’accès aux collaborateurs inscrits sans passer par la console Firebase.</p>
        </div>
        <span className="reset-count">{profiles.length}</span>
      </div>
      {error && <p className="reset-feedback error" role="alert">{error}</p>}
      {notice && <p className="reset-feedback success" role="status">{notice}</p>}
      {loading ? (
        <div className="empty-state">Chargement des comptes…</div>
      ) : profiles.length ? (
        <div className="reset-request-list">
          {profiles.map(profile => {
            const isSelf = profile.id === currentUserId
            return (
              <article className="reset-request" key={profile.id}>
                <div className="reset-request-info">
                  <span className="reset-request-icon">
                    {profile.role === 'admin' ? <ShieldCheck size={15} /> : <UsersRound size={15} />}
                  </span>
                  <div>
                    <strong>{profile.display_name || profile.email || 'Utilisateur sans nom'}{isSelf ? ' (Vous)' : ''}</strong>
                    <small>{profile.email || profile.id}</small>
                  </div>
                </div>
                <div className="reset-request-actions">
                  <select
                    className="role-select"
                    aria-label={`Rôle de ${profile.display_name || profile.email}`}
                    disabled={busyId === profile.id || isSelf}
                    value={profile.role}
                    onChange={event => { void changeRole(profile, event.target.value as UserRole) }}
                  >
                    {roleOptions.map(option => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </div>
              </article>
            )
          })}
        </div>
      ) : (
        <div className="reset-request-empty">
          <UsersRound size={17} />
          <span>Aucun compte trouvé.</span>
        </div>
      )}
    </section>
  )
}
