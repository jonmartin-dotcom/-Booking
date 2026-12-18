import { Fragment, useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { errText } from '../lib/format'
import { Field } from '../ui'

type Partner = { id: string; name: string; sender_id: string; customer_id: string | null; active: boolean; notes: string }
type Msg = {
  id: string; received_at: string; channel: string; sender_id: string; partner_id: string | null; external_ref: string
  status: 'imported' | 'duplicate' | 'failed'; error: string; order_id: string | null; orders: { order_no: string } | null
}

const STATUS = { imported: 'Ny ordre', duplicate: 'Fantes fra før', failed: 'Feilet' }
const blank = { name: '', sender_id: '', customer_id: '', notes: '' }

export default function Edi() {
  const { profile, contacts, refresh } = useData()
  const admin = profile.role === 'admin'
  const [partners, setPartners] = useState<Partner[]>([])
  const [log, setLog] = useState<Msg[]>([])
  const [v, setV] = useState(blank)
  const [msg, setMsg] = useState('')
  const [raw, setRaw] = useState<{ id: string; text: string } | null>(null)

  async function load() {
    const [p, m] = await Promise.all([
      supabase.from('edi_partners').select('*').order('name'),
      supabase.from('edi_messages').select('id, received_at, channel, sender_id, partner_id, external_ref, status, error, order_id, orders(order_no)').order('received_at', { ascending: false }).limit(100),
    ])
    if (p.error || m.error) { setMsg('Kunne ikke hente EDI: ' + errText(p.error || m.error) + '. Er supabase/migrations/20261218000000_edi.sql kjørt?'); return }
    setPartners(p.data as Partner[]); setLog(m.data as unknown as Msg[])
    if (m.data?.some(x => x.status === 'imported')) refresh()
  }
  useEffect(() => { load() }, [])

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!v.name.trim() || !v.sender_id.trim()) { setMsg('Navn og avsender-ID må fylles ut.'); return }
    const { error } = await supabase.from('edi_partners').insert({ name: v.name.trim(), sender_id: v.sender_id.trim(), customer_id: v.customer_id || null, notes: v.notes.trim() })
    setMsg(error ? 'Kunne ikke lagre: ' + errText(error) : 'Lagret.')
    if (!error) setV(blank)
    load()
  }
  async function set(id: string, d: Partial<Partner>) {
    const { error } = await supabase.from('edi_partners').update(d).eq('id', id)
    setMsg(error ? 'Kunne ikke lagre: ' + errText(error) : 'Lagret.')
    load()
  }
  async function showRaw(id: string) {
    if (raw?.id === id) { setRaw(null); return }
    const { data } = await supabase.from('edi_messages').select('raw').eq('id', id).single()
    setRaw({ id, text: (data as { raw: string } | null)?.raw ?? '' })
  }
  const pname = (id: string | null) => partners.find(p => p.id === id)?.name

  return (
    <div className="sheet">
      <h2>EDI <button type="button" onClick={load}>Oppdater</button></h2>
      <p className="note">Kunder som booker i Cargonizer eller et annet fraktsystem kan sende oppdragene rett hit (EDIFACT IFTMIN). Hvert oppdrag blir en ordre med status Booket, og kunden blir fraktbetaler. Samme sendingsnummer to ganger blir ikke en ny ordre.</p>

      <h3>Avsendere</h3>
      <p className="note">Avsender-ID er UNB-avsenderen i EDI-fila (IntegrationId som Logistra/Frakt24 har gitt kunden). Filer fra ukjente avsendere blir ikke til ordrer, men vises i loggen under.</p>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Navn</th><th>Avsender-ID</th><th>Kunde (fraktbetaler)</th><th>Aktiv</th></tr></thead>
          <tbody>
            {partners.map(p => (
              <tr key={p.id} style={{ cursor: 'default' }}>
                <td data-l="Navn"><strong>{p.name}</strong>{p.notes && <small>{p.notes}</small>}</td>
                <td data-l="Avsender-ID"><code>{p.sender_id}</code></td>
                <td data-l="Kunde">
                  <select aria-label={'Kunde for ' + p.name} disabled={!admin} className={p.customer_id ? undefined : 'bad'} value={p.customer_id ?? ''} onChange={e => set(p.id, { customer_id: e.target.value || null })}>
                    <option value="">Velg firma fra kontaktboken…</option>
                    {contacts.map(c => <option key={c.id} value={c.id}>{c.company}{c.city ? ' – ' + c.city : ''}</option>)}
                  </select>
                </td>
                <td data-l="Aktiv"><label className="chk"><input type="checkbox" disabled={!admin} checked={p.active} onChange={e => set(p.id, { active: e.target.checked })} /> Tar imot</label></td>
              </tr>
            ))}
            {!partners.length && <tr><td colSpan={4}><small>Ingen avsendere ennå.</small></td></tr>}
          </tbody>
        </table>
      </div>
      {admin && (
        <form onSubmit={add} noValidate>
          <div className="grid">
            <Field id="edi_name" label="Navn" span={2}><input id="edi_name" placeholder="Gulvhandelen" value={v.name} onChange={e => setV({ ...v, name: e.target.value })} /></Field>
            <Field id="edi_sid" label="Avsender-ID (UNB)" span={2}><input id="edi_sid" placeholder="F.eks. 6a95…" value={v.sender_id} onChange={e => setV({ ...v, sender_id: e.target.value })} /></Field>
            <Field id="edi_cust" label="Kunde" span={2}>
              <select id="edi_cust" value={v.customer_id} onChange={e => setV({ ...v, customer_id: e.target.value })}>
                <option value="">Velg firma…</option>
                {contacts.map(c => <option key={c.id} value={c.id}>{c.company}{c.city ? ' – ' + c.city : ''}</option>)}
              </select>
            </Field>
          </div>
          <div className="row"><button type="submit" className="pri">Legg til avsender</button></div>
        </form>
      )}
      <p className="msg">{msg}</p>

      <h3>Mottatt</h3>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Tid</th><th>Fra</th><th>Sendingsnr.</th><th>Resultat</th><th>Ordre</th><th></th></tr></thead>
          <tbody>
            {log.map(m => (
              <Fragment key={m.id}>
                <tr style={{ cursor: 'default' }}>
                  <td data-l="Tid">{new Date(m.received_at).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' })}<small>{m.channel === 'email' ? 'E-post' : 'HTTP'}</small></td>
                  <td data-l="Fra">{pname(m.partner_id) ?? <code>{m.sender_id || 'ukjent'}</code>}</td>
                  <td data-l="Sendingsnr.">{m.external_ref || '–'}</td>
                  <td data-l="Resultat"><span className={'pill ' + (m.status === 'failed' ? 'cancelled' : m.status === 'imported' ? 'delivered' : 'booked')}>{STATUS[m.status]}</span>{m.error && <small>{m.error}</small>}</td>
                  <td data-l="Ordre">{m.order_id ? <Link to={'/ordre/' + m.order_id}>{m.orders?.order_no ?? 'Åpne'}</Link> : '–'}</td>
                  <td><button type="button" className="ghost" onClick={() => showRaw(m.id)}>{raw?.id === m.id ? 'Skjul fil' : 'Vis fil'}</button></td>
                </tr>
                {raw?.id === m.id && <tr><td colSpan={6}><pre style={{ whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 300, overflow: 'auto' }}>{raw.text.replace(/'(?!\n)/g, "'\n")}</pre></td></tr>}
              </Fragment>
            ))}
            {!log.length && <tr><td colSpan={6}><small>Ingenting mottatt ennå.</small></td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  )
}
