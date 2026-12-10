import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { PARTY_FIELDS, errText } from '../lib/format'
import type { Contact, Profile } from '../lib/types'
import { inviteUrl } from '../lib/invite'
import { Dialog, Field, useConfirm } from '../ui'

type Def = { key: keyof Omit<Contact, 'id'>; label: string; span: number; type?: string; required?: boolean }
const INVOICE: Def[] = [
  { key: 'org_no', label: 'Organisasjonsnummer', span: 3 },
  { key: 'customer_no', label: 'Kundenummer', span: 3 },
  { key: 'invoice_email', label: 'Faktura-e-post (eller EHF)', span: 6, type: 'email' },
  { key: 'invoice_address', label: 'Fakturaadresse (hvis annen)', span: 6 },
  { key: 'invoice_zip', label: 'Postnummer', span: 2 },
  { key: 'invoice_city', label: 'Sted', span: 4 },
  { key: 'invoice_ref', label: 'Fakturareferanse / PO', span: 3 },
  { key: 'payment_days', label: 'Betalingsfrist (dager)', span: 3, type: 'number' },
  { key: 'notes', label: 'Notater', span: 6 },
]
const ALL: Def[] = [...PARTY_FIELDS, ...INVOICE]
type Form = Record<string, string>
const empty = (): Form => Object.fromEntries(ALL.map(f => [f.key, f.key === 'country' ? 'Norge' : '']))

export default function Contacts() {
  const { contacts, orders, refresh, loading } = useData()
  const [q, setQ] = useState('')
  const [edit, setEdit] = useState<{ open: boolean; c: Contact | null }>({ open: false, c: null })
  const [v, setV] = useState<Form>(empty())
  const [msg, setMsg] = useState('')
  const confirm = useConfirm()

  useEffect(() => {
    if (!edit.open) return
    setV(edit.c ? Object.fromEntries(ALL.map(f => [f.key, edit.c![f.key] == null ? '' : String(edit.c![f.key])])) : empty())
    setMsg('')
  }, [edit])

  const ql = q.trim().toLowerCase()
  const list = contacts.filter(c => !ql || [c.company, c.city, c.org_no, c.contact_person].join(' ').toLowerCase().includes(ql))
  const close = () => setEdit({ open: false, c: null })

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!v.company.trim()) { setMsg('Firmanavn må fylles ut.'); return }
    const row: Record<string, string | number | null> = Object.fromEntries(ALL.map(f => [f.key, v[f.key].trim()]))
    row.payment_days = v.payment_days.trim() ? Number(v.payment_days) : null
    const { error } = edit.c ? await supabase.from('contacts').update(row).eq('id', edit.c.id) : await supabase.from('contacts').insert(row)
    if (error) { setMsg(error.code === '23505' ? 'Et firma med dette navnet finnes allerede i kontaktboken.' : 'Kunne ikke lagre: ' + errText(error)); return }
    await refresh(); close()
  }
  async function del() {
    if (!edit.c || !(await confirm.ask(`Slette ${edit.c.company} fra kontaktboken? Eksisterende ordrer beholder adressene.`))) return
    const { error } = await supabase.from('contacts').delete().eq('id', edit.c.id)
    if (error) { setMsg('Kunne ikke slette: ' + errText(error)); return }
    await refresh(); close()
  }
  const input = (f: Def) => (
    <Field key={f.key} id={'k_' + f.key} label={f.label} span={f.span} required={f.key === 'company'}>
      <input id={'k_' + f.key} type={f.type ?? 'text'} autoFocus={f.key === 'company'} value={v[f.key] ?? ''} onChange={e => setV(x => ({ ...x, [f.key]: e.target.value }))} />
    </Field>
  )

  return (
    <div className="sheet">
      {confirm.node}
      <Dialog open={edit.open} onClose={close} title={edit.c ? 'Rediger firma' : 'Nytt firma'}>
        <form onSubmit={submit} noValidate>
          <div className="grid">{PARTY_FIELDS.map(input)}</div>
          <h3 style={{ fontSize: 17, margin: '18px 0 8px' }}>Fakturainformasjon</h3>
          <div className="grid">{INVOICE.map(input)}</div>
          {edit.c && <PortalInvite contact={edit.c} />}
          <p className="msg err">{msg}</p>
          <div className="row">
            {edit.c && <button type="button" className="ghost" onClick={del}>Slett firma</button>}
            <button type="button" onClick={close}>Avbryt</button>
            <button type="submit" className="pri">Lagre firma</button>
          </div>
        </form>
      </Dialog>
      <h2>Kontaktbok <button type="button" className="pri" onClick={() => setEdit({ open: true, c: null })}>Legg til firma</button></h2>
      <div className="tools"><input type="search" placeholder="Søk firma, sted, org.nr." aria-label="Søk i kontakter" value={q} onChange={e => setQ(e.target.value)} /></div>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Firma</th><th>Adresse</th><th>Kontakt</th><th>Org.nr.</th><th>Faktura-e-post</th><th className="num">Ordrer</th></tr></thead>
          <tbody>
            {list.map(c => (
              <tr key={c.id} onClick={() => setEdit({ open: true, c })}>
                <td data-l="Firma"><strong>{c.company}</strong><small>{c.reference}</small></td>
                <td data-l="Adresse">{c.address}<small>{c.zip} {c.city}, {c.country}</small></td>
                <td data-l="Kontakt">{c.contact_person}<small>{c.phone} {c.email}</small></td>
                <td data-l="Org.nr.">{c.org_no}</td>
                <td data-l="Faktura-e-post">{c.invoice_email}</td>
                <td data-l="Ordrer" className="num">{orders.filter(o => o.sender_contact_id === c.id || o.receiver_contact_id === c.id || o.payer_contact_id === c.id).length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!list.length && <div className="empty">{loading ? 'Laster…' : contacts.length ? 'Ingen firmaer passer søket.' : 'Ingen firmaer ennå. De lagres her automatisk når du booker en ordre, eller du kan legge dem inn nå.'}</div>}
    </div>
  )
}

// Kundeportal: invitasjonslenke for firmaet og brukerne som allerede er koblet til det
function PortalInvite({ contact }: { contact: Contact }) {
  const [token, setToken] = useState<string | null | undefined>(undefined)
  const [users, setUsers] = useState<Profile[]>([])
  const [note, setNote] = useState('')
  const load = async () => {
    const [i, u] = await Promise.all([
      supabase.from('customer_invites').select('token').eq('contact_id', contact.id).is('revoked_at', null).order('created_at', { ascending: false }).limit(1),
      supabase.from('profiles').select('*').eq('contact_id', contact.id).eq('role', 'customer').order('created_at'),
    ])
    if (i.error) { setNote('Kundeportalen er ikke satt opp i databasen ennå (kjør kundeportal-SQL-en).'); setToken(null); return }
    setToken(i.data?.[0]?.token ?? null)
    setUsers((u.data as Profile[]) ?? [])
  }
  useEffect(() => { load() }, [contact.id]) // eslint-disable-line react-hooks/exhaustive-deps

  async function create() {
    // Én aktiv lenke per firma: en ny lenke stopper den gamle
    await supabase.from('customer_invites').update({ revoked_at: new Date().toISOString() }).eq('contact_id', contact.id).is('revoked_at', null)
    const { error } = await supabase.from('customer_invites').insert({ contact_id: contact.id })
    setNote(error ? 'Kunne ikke lage lenke: ' + errText(error) : 'Ny lenke er laget. Kopier den og send den til kunden.')
    load()
  }
  async function stop() {
    await supabase.from('customer_invites').update({ revoked_at: new Date().toISOString() }).eq('contact_id', contact.id).is('revoked_at', null)
    setNote('Lenken virker ikke lenger. Brukere som allerede er registrert beholder tilgangen (fjern den under Brukere).')
    load()
  }
  async function copy() {
    try { await navigator.clipboard.writeText(inviteUrl(token!)); setNote('Lenken er kopiert.') }
    catch { setNote('Kunne ikke kopiere. Marker lenken og kopier den selv.') }
  }

  return (
    <div style={{ marginTop: 18 }}>
      <h3 style={{ fontSize: 17, margin: '0 0 8px' }}>Kundeportal</h3>
      <p className="note" style={{ marginTop: 0 }}>Send lenken til kunden. Den som registrerer seg via lenken blir koblet til {contact.company} og kan bestille og følge firmaets ordrer. Lenken kan brukes av flere i firmaet.</p>
      {token && <input readOnly aria-label="Invitasjonslenke" value={inviteUrl(token)} onFocus={e => e.target.select()} />}
      <div className="row" style={{ justifyContent: 'flex-start', marginTop: 8 }}>
        {token && <button type="button" className="pri" onClick={copy}>Kopier lenke</button>}
        {token !== undefined && <button type="button" onClick={create}>{token ? 'Lag ny lenke' : 'Lag invitasjonslenke'}</button>}
        {token && <button type="button" className="ghost" onClick={stop}>Stopp lenken</button>}
      </div>
      {users.length > 0 && <p className="note">Brukere i portalen: {users.map(u => u.full_name ? `${u.full_name} (${u.email})` : u.email).join(', ')}</p>}
      {note && <p className="msg good" style={{ margin: '6px 0 0' }}>{note}</p>}
    </div>
  )
}
