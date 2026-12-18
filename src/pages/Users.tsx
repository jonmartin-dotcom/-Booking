import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { errText } from '../lib/format'
import type { Profile } from '../lib/types'

const ROLES: { id: Profile['role']; label: string }[] = [
  { id: 'pending', label: 'Venter (ingen tilgang)' },
  { id: 'broker', label: 'Booker' },
  { id: 'admin', label: 'Administrator' },
  { id: 'driver', label: 'Sjåfør (sjåførapp)' },
  { id: 'customer', label: 'Kunde (kundeportal)' },
]

export default function Users() {
  const { profile: me, carriers, contacts } = useData()
  const [users, setUsers] = useState<Profile[]>([])
  const [msg, setMsg] = useState('')
  const load = () => supabase.from('profiles').select('*').order('created_at').then(({ data, error }) => { if (error) setMsg(errText(error)); else setUsers(data as Profile[]) })
  useEffect(() => { load() }, [])

  async function set(id: string, d: Partial<Profile>) {
    const { data, error } = await supabase.from('profiles').update(d).eq('id', id).select('id')
    // Databasen lar bare administratorer endre brukere. Da blir ingen rader endret, uten feilmelding.
    setMsg(error ? 'Kunne ikke lagre: ' + errText(error)
      : !data?.length ? 'Ikke lagret: bare en administrator kan endre roller og koblinger. Be en administrator gjøre det.'
      : 'Lagret.')
    load()
  }

  return (
    <div className="sheet">
      <h2>Brukere</h2>
      <p className="note">Nye brukere oppretter konto på innloggingssiden og får tilgang når du gir dem en rolle her. Kundebrukere får rollen Kunde og kobles til firmaet sitt i kontaktboken. De ser bare kundeportalen og ordrene til sitt eget firma.</p>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Navn</th><th>Rolle</th><th>Fakturering</th><th>Transportør (sjåfører) / firma (kunder)</th></tr></thead>
          <tbody>
            {users.map(u => (
              <tr key={u.id} style={{ cursor: 'default' }}>
                <td data-l="Navn"><strong>{u.full_name || '–'}</strong><small>{u.email}{u.id === me.id ? ' (deg)' : ''}</small></td>
                <td data-l="Rolle">
                  <select aria-label={'Rolle for ' + u.full_name} value={u.role} disabled={u.id === me.id} onChange={e => set(u.id, { role: e.target.value as Profile['role'] })}>
                    {ROLES.map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
                  </select>
                </td>
                <td data-l="Fakturering">
                  {u.role === 'admin' ? <small>Alltid (administrator)</small> : u.role === 'broker' && (
                    <label className="chk"><input type="checkbox" checked={!!u.can_invoice} onChange={e => set(u.id, { can_invoice: e.target.checked })} /> Kan fakturere</label>
                  )}
                </td>
                <td data-l="Transportør">
                  {u.role === 'driver' && (
                    <select aria-label="Transportør" value={u.carrier_id ?? ''} onChange={e => set(u.id, { carrier_id: e.target.value || null })}>
                      <option value="">Velg…</option>
                      {carriers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  )}
                  {u.role === 'customer' && (
                    <select aria-label="Kunde" className={u.contact_id ? undefined : 'bad'} value={u.contact_id ?? ''} onChange={e => set(u.id, { contact_id: e.target.value || null })}>
                      <option value="">Velg firma fra kontaktboken…</option>
                      {contacts.map(c => <option key={c.id} value={c.id}>{c.company}{c.city ? ' – ' + c.city : ''}</option>)}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="msg">{msg}</p>
    </div>
  )
}
