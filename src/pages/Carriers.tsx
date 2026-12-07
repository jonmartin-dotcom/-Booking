import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { errText } from '../lib/format'
import type { Carrier } from '../lib/types'
import { Dialog, Field, useConfirm } from '../ui'

const FIELDS: { key: keyof Omit<Carrier, 'id'>; label: string; span: number; type?: string; required?: boolean; placeholder?: string }[] = [
  { key: 'name', label: 'Firma- eller sjåførnavn', span: 6, required: true },
  { key: 'contact_person', label: 'Kontaktperson / sjåfør', span: 3 },
  { key: 'org_no', label: 'Org.nr.', span: 3 },
  { key: 'phone', label: 'Telefon', span: 3, type: 'tel' },
  { key: 'email', label: 'E-post', span: 3, type: 'email' },
  { key: 'notes', label: 'Bil / notater', span: 6, placeholder: 'F.eks. 18 t med bakløfter, ADR' },
]
const empty = () => Object.fromEntries(FIELDS.map(f => [f.key, ''])) as Omit<Carrier, 'id'>

export function CarrierDialog({ open, carrier, onClose, onSaved }: { open: boolean; carrier: Carrier | null; onClose: () => void; onSaved?: (c: Carrier) => void }) {
  const { refresh, orders } = useData()
  const [v, setV] = useState(empty())
  const [msg, setMsg] = useState('')
  const confirm = useConfirm()
  useEffect(() => { if (open) { setV(carrier ? { ...empty(), ...carrier } : empty()); setMsg('') } }, [open, carrier])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!v.name.trim()) { setMsg('Navn må fylles ut.'); return }
    const row = Object.fromEntries(FIELDS.map(f => [f.key, String(v[f.key] ?? '').trim()]))
    const q = carrier ? supabase.from('carriers').update(row).eq('id', carrier.id) : supabase.from('carriers').insert(row)
    const { data, error } = await q.select().single()
    if (error) { setMsg('Kunne ikke lagre: ' + errText(error)); return }
    await refresh(); onSaved?.(data as Carrier); onClose()
  }
  async function del() {
    if (!carrier) return
    const n = orders.filter(o => o.carrier_id === carrier.id).length
    if (!(await confirm.ask(`Slette ${carrier.name}?${n ? ` ${n} ordre(r) mister koblingen.` : ''}`))) return
    const { error } = await supabase.from('carriers').delete().eq('id', carrier.id)
    if (error) { setMsg('Kunne ikke slette: ' + errText(error)); return }
    await refresh(); onClose()
  }

  return (
    <>
      {confirm.node}
      <Dialog open={open} onClose={onClose} title={carrier ? 'Rediger transportør' : 'Ny transportør'}>
        <form onSubmit={submit} noValidate>
          <div className="grid">
            {FIELDS.map(f => (
              <Field key={f.key} id={'c_' + f.key} label={f.label} span={f.span} required={f.required}>
                <input id={'c_' + f.key} type={f.type ?? 'text'} placeholder={f.placeholder} autoFocus={f.key === 'name'} value={String(v[f.key] ?? '')} onChange={e => setV(x => ({ ...x, [f.key]: e.target.value }))} />
              </Field>
            ))}
          </div>
          <p className="msg err">{msg}</p>
          <div className="row">
            {carrier && <button type="button" className="ghost" onClick={del}>Slett transportør</button>}
            <button type="button" onClick={onClose}>Avbryt</button>
            <button type="submit" className="pri">Lagre transportør</button>
          </div>
        </form>
      </Dialog>
    </>
  )
}

export default function Carriers() {
  const { carriers, orders, loading } = useData()
  const [edit, setEdit] = useState<{ open: boolean; c: Carrier | null }>({ open: false, c: null })
  return (
    <div className="sheet">
      <CarrierDialog open={edit.open} carrier={edit.c} onClose={() => setEdit({ open: false, c: null })} />
      <h2>Transportører <button type="button" className="pri" onClick={() => setEdit({ open: true, c: null })}>Legg til transportør</button></h2>
      <p className="note">Sjåfører og transportfirmaer du kan tildele ordrer.</p>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Firma / sjåfør</th><th>Kontakt</th><th>Telefon</th><th>E-post</th><th>Org.nr.</th><th className="num">Ordrer</th></tr></thead>
          <tbody>
            {carriers.map(c => (
              <tr key={c.id} onClick={() => setEdit({ open: true, c })}>
                <td data-l="Firma / sjåfør"><strong>{c.name}</strong><small>{c.notes}</small></td>
                <td data-l="Kontakt">{c.contact_person}</td><td data-l="Telefon">{c.phone}</td><td data-l="E-post">{c.email}</td><td data-l="Org.nr.">{c.org_no}</td>
                <td data-l="Ordrer" className="num">{orders.filter(o => o.carrier_id === c.id).length}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!carriers.length && <div className="empty">{loading ? 'Laster…' : 'Ingen transportører ennå. Legg inn sjåfører og transportfirmaer her.'}</div>}
    </div>
  )
}
