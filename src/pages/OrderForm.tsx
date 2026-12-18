import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { PARTY_FIELDS, STATUSES, dimVolume, emptyParty, statusLabel, errText, fileSize, loadMeters, nok, num, pickParty, totals } from '../lib/format'
import type { Colli, Contact, Doc, Order, Party, Status } from '../lib/types'
import { Field, useConfirm } from '../ui'
import { CarrierDialog } from './Carriers'

type Side = 's' | 'r'
const blankColli = (): Colli => ({ qty: 1, description: '', length_cm: '', width_cm: '', height_cm: '', volume_m3: '', weight_kg: '' })
const DIMS = ['length_cm', 'width_cm', 'height_cm'] as const
const optNum = (v: unknown) => (v === '' || v == null ? null : Number(v))
const key = (s: string) => s.trim().toLowerCase()

export default function OrderForm() {
  const { id } = useParams()
  const nav = useNavigate()
  const { orders, contacts, carriers, drivers, refresh, loading } = useData()
  const editing = useMemo(() => (id ? orders.find(o => o.id === id) ?? null : null), [id, orders])
  const confirm = useConfirm()

  const [party, setParty] = useState<Record<Side, Party>>({ s: emptyParty(), r: emptyParty() })
  const [pick, setPick] = useState<Record<Side, string>>({ s: '', r: '' })
  const [save, setSave] = useState<Record<Side, boolean>>({ s: true, r: true })
  const [colli, setColli] = useState<Colli[]>([blankColli()])
  const [f, setF] = useState({ pickup_date: '', delivery_date: '', promised_date: '', bill_to: 'sender', status: 'booked' as Status, carrier_id: '', price_customer: '', price_carrier: '', notes: '' })
  const [vatFree, setVatFree] = useState(false)
  const [invoiceText, setInvoiceText] = useState('')
  const [driverId, setDriverId] = useState('')
  const [payerId, setPayerId] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [docs, setDocs] = useState<Doc[]>([])
  const [events, setEvents] = useState<{ id: string; type: string; note: string; created_by: string | null; created_at: string }[]>([])
  const [pending, setPending] = useState<File[]>([])
  const [bad, setBad] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState<{ t: string; cls?: string; link?: string }>({ t: 'Felt merket * må fylles ut.' })
  const [busy, setBusy] = useState(false)
  const [newCarrier, setNewCarrier] = useState(false)
  const [over, setOver] = useState(false)
  const loadedFor = useRef<string | null>(null)
  const loadedFrom = useRef<Order | null>(null)

  // Load an order into the form (once per order id)
  useEffect(() => {
    const target = id ?? 'new'
    if (loadedFor.current === target) return
    if (id && !editing) return
    loadedFor.current = target
    const o = editing
    setParty({ s: pickParty(o?.sender), r: pickParty(o?.receiver) })
    setPick({ s: o?.sender_contact_id ?? '', r: o?.receiver_contact_id ?? '' })
    setSave({ s: true, r: true })
    setColli(o?.order_colli?.length ? o.order_colli.map(c => ({ ...c, length_cm: c.length_cm ?? '', width_cm: c.width_cm ?? '', height_cm: c.height_cm ?? '' })) : [blankColli()])
    setF({
      pickup_date: o?.pickup_date ?? '', delivery_date: o?.delivery_date ?? '', promised_date: o?.promised_date ?? '',
      bill_to: o?.bill_to ?? 'sender', status: o?.status ?? 'booked', carrier_id: o?.carrier_id ?? '',
      price_customer: o?.price_customer != null ? String(o.price_customer) : '', price_carrier: o?.price_carrier != null ? String(o.price_carrier) : '',
      notes: o?.notes ?? '',
    })
    setVatFree(!!o?.vat_free)
    setInvoiceText(o?.invoice_text ?? '')
    setDriverId(o?.driver_id ?? '')
    setPayerId(o?.payer_contact_id ?? '')
    setCustomerId(o?.customer_id ?? '')
    loadedFrom.current = o
    setPending([]); setBad(new Set()); setDocs([]); setEvents([])
    if (o) supabase.from('order_events').select('*').eq('order_id', o.id).order('created_at', { ascending: false }).then(({ data }) => setEvents(data ?? []))
    if (o) supabase.from('order_documents').select('*').eq('order_id', o.id).order('created_at').then(({ data }) => setDocs((data as Doc[]) ?? []))
  }, [id, editing])

  // The order changed outside this form (driver app, Planning, a colleague). Take over the fields
  // the user has not touched here, and reload documents and history, so a later save does not
  // write old values back.
  useEffect(() => {
    const was = loadedFrom.current
    if (!editing || !was || was.id !== editing.id || was.updated_at === editing.updated_at) return
    loadedFrom.current = editing
    const keys = ['status', 'pickup_date', 'delivery_date', 'promised_date', 'carrier_id', 'notes'] as const
    setF(cur => {
      const next = { ...cur }
      for (const k of keys) if ((cur[k] ?? '') === ((was[k] as string | null) ?? '')) (next as Record<string, string>)[k] = (editing[k] as string | null) ?? ''
      return next
    })
    setDriverId(cur => cur === (was.driver_id ?? '') ? editing.driver_id ?? '' : cur)
    supabase.from('order_events').select('*').eq('order_id', editing.id).order('created_at', { ascending: false }).then(({ data }) => setEvents(data ?? []))
    supabase.from('order_documents').select('*').eq('order_id', editing.id).order('created_at').then(({ data }) => setDocs((data as Doc[]) ?? []))
    if (was.status !== editing.status) setMsg({ t: `Status er endret til ${statusLabel(editing.status)}.`, cls: 'good' })
  }, [editing])

  const clearBad = (k: string) => setBad(b => { if (!b.has(k)) return b; const n = new Set(b); n.delete(k); return n })
  const setPartyField = (side: Side, k: keyof Party, v: string) => {
    setParty(p => ({ ...p, [side]: { ...p[side], [k]: v } })); clearBad(side + k)
    if (k === 'company') {
      const c = contacts.find(x => key(x.company) === key(v))
      if (c) applyContact(side, c); else setPick(p => ({ ...p, [side]: '' }))
    }
  }
  function applyContact(side: Side, c: Contact) {
    setParty(p => ({ ...p, [side]: pickParty(c) }))
    setPick(p => ({ ...p, [side]: c.id }))
    setBad(b => new Set([...b].filter(x => !x.startsWith(side))))
  }
  const setFv = (k: keyof typeof f, v: string) => { setF(x => ({ ...x, [k]: v })); clearBad(k) }
  const setColliField = (i: number, k: keyof Colli, v: string) => {
    setColli(cs => cs.map((c, j) => {
      if (j !== i) return c
      const n = { ...c, [k]: v }
      // Når lengde, bredde og høyde er fylt ut, regnes volumet ut automatisk (kan overstyres etterpå)
      if ((DIMS as readonly string[]).includes(k)) { const vol = dimVolume(n); if (vol != null) n.volume_m3 = String(vol) }
      return n
    }))
    clearBad(`c${k}${i}`); if ((DIMS as readonly string[]).includes(k)) clearBad(`cvolume_m3${i}`)
  }

  const t = totals(colli)
  const margin = f.price_customer !== '' && f.price_carrier !== '' ? Number(f.price_customer) - Number(f.price_carrier) : null

  function validate() {
    const b = new Set<string>()
    for (const side of ['s', 'r'] as Side[]) for (const pf of PARTY_FIELDS) if (pf.required && !party[side][pf.key].trim()) b.add(side + pf.key)
    colli.forEach((c, i) => {
      if (!(Number(c.qty) >= 1)) b.add(`cqty${i}`)
      if (c.weight_kg === '' || Number(c.weight_kg) < 0) b.add(`cweight_kg${i}`)
      for (const k of ['volume_m3', ...DIMS] as const) if (c[k] !== '' && c[k] != null && !(Number(c[k]) >= 0)) b.add(`c${k}${i}`)
    })
    if (f.bill_to === 'payer' && !payerId) b.add('payer')
    for (const k of ['carrier_id', 'price_customer', 'price_carrier'] as const) if (f[k] === '' && !(k === 'carrier_id' && driverId)) b.add(k)
    setBad(b)
    if (b.size) {
      setMsg({ t: `${b.size} felt må fylles ut.`, cls: 'err' })
      setTimeout(() => document.querySelector<HTMLElement>('.bad')?.focus(), 0)
    }
    return b.size === 0
  }

  async function saveContact(side: Side): Promise<string | null> {
    const p = party[side]
    const existing = contacts.find(c => c.id === pick[side]) ?? contacts.find(c => key(c.company) === key(p.company))
    if (!save[side]) return existing?.id ?? null
    if (existing) {
      if (PARTY_FIELDS.some(pf => (existing[pf.key] ?? '') !== p[pf.key])) {
        const { error } = await supabase.from('contacts').update(p).eq('id', existing.id)
        if (error) throw error
      }
      return existing.id
    }
    const { data, error } = await supabase.from('contacts').insert(p).select('id').single()
    if (!error) return data.id as string
    const { data: hit } = await supabase.from('contacts').select('id').ilike('company', p.company.trim()).maybeSingle()
    if (hit) return hit.id as string
    throw error
  }

  async function uploadFiles(orderId: string, files: File[]) {
    const failed: string[] = []
    for (const file of files) {
      const path = `${orderId}/${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]+/g, '_')}`
      const up = await supabase.storage.from('documents').upload(path, file, { contentType: file.type || undefined })
      if (up.error) { failed.push(file.name); continue }
      const { error } = await supabase.from('order_documents').insert({ order_id: orderId, name: file.name, storage_path: path, size_bytes: file.size, content_type: file.type })
      if (error) failed.push(file.name)
    }
    return failed
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!validate()) return
    setBusy(true)
    try {
      const sId = await saveContact('s')
      const rId = key(party.r.company) === key(party.s.company) ? sId : await saveContact('r')
      let status = f.status
      if (status === 'booked' && (driverId || (!editing && f.carrier_id))) status = 'assigned'
      const payload = { id: editing?.id ?? '', ...f, status, sender: party.s, receiver: party.r, sender_contact_id: sId ?? '', receiver_contact_id: rId ?? '' }
      const colliRows = colli.map(c => ({ qty: Number(c.qty), description: c.description.trim(), volume_m3: Number(c.volume_m3) || 0, weight_kg: Number(c.weight_kg), length_cm: optNum(c.length_cm), width_cm: optNum(c.width_cm), height_cm: optNum(c.height_cm) }))
      const { data, error } = await supabase.rpc('save_order', { p_order: payload, p_colli: colliRows })
      if (error) throw error
      const saved = data as Order
      const payer = f.bill_to === 'payer' ? payerId : ''
      // Send only the fields that changed, so one field the database lacks (a migration not run yet)
      // does not stop the others, such as assigning a driver.
      const extra: Partial<Order> = {}
      if (!!saved.vat_free !== vatFree) extra.vat_free = vatFree
      if ((saved.invoice_text ?? '') !== invoiceText.trim()) extra.invoice_text = invoiceText.trim()
      if ((saved.driver_id ?? '') !== driverId) extra.driver_id = driverId || null
      if ((saved.payer_contact_id ?? '') !== payer) extra.payer_contact_id = payer || null
      if ((saved.customer_id ?? '') !== customerId) extra.customer_id = customerId || null
      if (Object.keys(extra).length) {
        const { error: vErr } = await supabase.from('orders').update(extra).eq('id', saved.id)
        if (vErr) throw vErr
      }
      const failed = pending.length ? await uploadFiles(saved.id, pending) : []
      await refresh()
      const note = failed.length ? ` Disse filene ble ikke lastet opp: ${failed.join(', ')}.` : ''
      if (editing) {
        setPending([])
        const { data: d } = await supabase.from('order_documents').select('*').eq('order_id', saved.id).order('created_at')
        setDocs((d as Doc[]) ?? [])
        setMsg({ t: `Ordre ${saved.order_no} er lagret.${note}`, cls: failed.length ? 'err' : 'good' })
      } else {
        clearForm()
        setMsg({ t: `Ordre ${saved.order_no} er booket.${note}`, cls: failed.length ? 'err' : 'good', link: saved.id })
        window.scrollTo({ top: 0, behavior: 'smooth' })
      }
    } catch (err) {
      setMsg({ t: 'Kunne ikke lagre: ' + errText(err), cls: 'err' })
    }
    setBusy(false)
  }

  function clearForm() {
    setParty({ s: emptyParty(), r: emptyParty() }); setPick({ s: '', r: '' }); setSave({ s: true, r: true })
    setColli([blankColli()]); setPending([]); setBad(new Set()); setVatFree(false); setDriverId(''); setPayerId(''); setCustomerId('')
    setF({ pickup_date: '', delivery_date: '', promised_date: '', bill_to: 'sender', status: 'booked', carrier_id: '', price_customer: '', price_carrier: '', notes: '' })
    setMsg({ t: 'Felt merket * må fylles ut.' })
  }

  async function openDoc(d: Doc) {
    const { data, error } = await supabase.storage.from('documents').createSignedUrl(d.storage_path, 300)
    if (error || !data) { setMsg({ t: 'Kunne ikke åpne filen.', cls: 'err' }); return }
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  async function deleteDoc(d: Doc) {
    if (!(await confirm.ask(`Slette ${d.name}?`))) return
    await supabase.storage.from('documents').remove([d.storage_path])
    await supabase.from('order_documents').delete().eq('id', d.id)
    setDocs(ds => ds.filter(x => x.id !== d.id))
  }
  async function resolveDeviation() {
    if (!editing) return
    const { error } = await supabase.from('orders').update({ deviation: '', deviation_at: null }).eq('id', editing.id)
    if (error) { setMsg({ t: 'Kunne ikke lagre: ' + errText(error), cls: 'err' }); return }
    await supabase.from('order_events').insert({ order_id: editing.id, type: 'deviation_resolved', note: editing.deviation })
    await refresh()
    setMsg({ t: 'Avviket er markert som løst.', cls: 'good' })
  }
  async function deleteOrder() {
    if (!editing || !(await confirm.ask(`Slette ordre ${editing.order_no}?`))) return
    if (docs.length) await supabase.storage.from('documents').remove(docs.map(d => d.storage_path))
    const { error } = await supabase.from('orders').delete().eq('id', editing.id)
    if (error) { setMsg({ t: 'Kunne ikke slette: ' + errText(error), cls: 'err' }); return }
    await refresh(); nav('/ordre')
  }
  const addFiles = (list: FileList | File[]) => { const files = Array.from(list); setPending(p => [...p, ...files]) }

  if (id && !editing) return <div className="sheet">{loading ? 'Laster…' : <>Fant ikke ordren. <Link className="link" to="/ordre">Til ordrelisten</Link></>}</div>

  const cls = (k: string) => (bad.has(k) ? 'bad' : undefined)

  return (
    <form onSubmit={submit} noValidate>
      {confirm.node}
      <CarrierDialog open={newCarrier} carrier={null} onClose={() => setNewCarrier(false)} onSaved={c => { setFv('carrier_id', c.id) }} />
      {editing?.deviation && (
        <div className="warn" style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', borderColor: 'var(--bad)' }}>
          <span style={{ flex: 1 }}><strong>Avvik fra sjåfør:</strong> {editing.deviation}{editing.deviation_at && <small> · {new Date(editing.deviation_at).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' })}</small>}</span>
          <button type="button" onClick={resolveDeviation}>Marker som løst</button>
        </div>
      )}
      <div className="sheet">
        <h2><span>{editing ? 'Rediger ordre' : 'Ny transportordre'}</span> <small>{editing?.order_no}</small></h2>
        <div className="two">
          {(['s', 'r'] as Side[]).map(side => (
            <div className="party" key={side}>
              <h3>{side === 's' ? 'Avsender' : 'Mottaker'} <small className="note" style={{ margin: 0 }}>{side === 's' ? 'Hentes hos' : 'Leveres til'}</small></h3>
              <div className="pick">
                <div>
                  <label htmlFor={side + '_pick'}>Fra kontaktboken</label>
                  <select id={side + '_pick'} value={pick[side]} onChange={e => { const c = contacts.find(x => x.id === e.target.value); if (c) applyContact(side, c); else setPick(p => ({ ...p, [side]: '' })) }}>
                    <option value="">Nytt firma / skriv under…</option>
                    {contacts.map(c => <option key={c.id} value={c.id}>{c.company}{c.city ? ' – ' + c.city : ''}</option>)}
                  </select>
                </div>
                <label className="chk"><input type="checkbox" checked={save[side]} onChange={e => setSave(s => ({ ...s, [side]: e.target.checked }))} /> Lagre i kontaktboken</label>
              </div>
              <div className="grid">
                {PARTY_FIELDS.map(pf => (
                  <Field key={pf.key} id={side + '_' + pf.key} label={pf.label} required={pf.required} span={pf.span}>
                    <input id={side + '_' + pf.key} type={pf.type ?? 'text'} className={cls(side + pf.key)} value={party[side][pf.key]}
                      list={pf.key === 'company' ? 'companies' : undefined} autoComplete={pf.key === 'company' ? 'off' : undefined}
                      onChange={e => setPartyField(side, pf.key, e.target.value)} />
                  </Field>
                ))}
              </div>
            </div>
          ))}
        </div>
        <datalist id="companies">{contacts.map(c => <option key={c.id} value={c.company} />)}</datalist>
        <div className="grid" style={{ marginTop: 14 }}>
          <Field id="pickup_date" label="Hentedato" span={2}><input id="pickup_date" type="date" value={f.pickup_date} onChange={e => setFv('pickup_date', e.target.value)} /></Field>
          <Field id="delivery_date" label="Planlagt levering" span={2}><input id="delivery_date" type="date" value={f.delivery_date} onChange={e => setFv('delivery_date', e.target.value)} /></Field>
          <Field id="promised_date" label="Lovet levering" span={2}><input id="promised_date" type="date" value={f.promised_date} onChange={e => setFv('promised_date', e.target.value)} /></Field>
          <Field id="bill_to" label="Faktureres til" span={3}>
            <select id="bill_to" value={f.bill_to} onChange={e => { setFv('bill_to', e.target.value); clearBad('payer') }}>
              <option value="sender">Avsender</option><option value="receiver">Mottaker</option><option value="payer">Annen kunde (fraktbetaler)</option>
            </select>
          </Field>
          <Field id="status" label="Status" span={3}>
            <select id="status" value={f.status} onChange={e => setFv('status', e.target.value)}>{STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          </Field>
          <Field id="customer_id" label="Synlig i kundeportalen for" span={6}>
            <select id="customer_id" value={customerId} onChange={e => setCustomerId(e.target.value)}>
              <option value="">Ingen kunde (vises ikke i kundeportalen)</option>
              {contacts.map(c => <option key={c.id} value={c.id}>{c.company}{c.city ? ' – ' + c.city : ''}</option>)}
            </select>
          </Field>
          {f.bill_to === 'payer' && (
            <Field id="payer" label="Fraktbetaler (fra kontaktboken)" required span={6}>
              <select id="payer" className={cls('payer')} value={payerId} onChange={e => { setPayerId(e.target.value); clearBad('payer') }}>
                <option value="">Velg kunde som betaler frakten…</option>
                {contacts.map(c => <option key={c.id} value={c.id}>{c.company}{c.city ? ' – ' + c.city : ''}</option>)}
              </select>
            </Field>
          )}
        </div>
      </div>

      <div className="sheet">
        <h2>Gods <small>Mål, volum og vekt er per kolli. Fyll inn L × B × H, så regnes volum og lastemeter ut.</small></h2>
        {colli.map((c, i) => {
          const q = Number(c.qty) || 0
          return (
            <div className="colli" key={i}>
              <div><label htmlFor={`cq${i}`}>Antall</label><input id={`cq${i}`} type="number" min={1} step={1} className={cls(`cqty${i}`)} value={c.qty} onChange={e => setColliField(i, 'qty', e.target.value)} /></div>
              <div className="d"><label htmlFor={`cd${i}`}>Beskrivelse</label><input id={`cd${i}`} placeholder="Pall, kasse, kolli…" value={c.description} onChange={e => setColliField(i, 'description', e.target.value)} /></div>
              {DIMS.map((k, n) => (
                <div key={k} className="dm"><label htmlFor={`c${k}${i}`}>{['L', 'B', 'H'][n]} cm</label><input id={`c${k}${i}`} type="number" min={0} step="1" inputMode="decimal" className={cls(`c${k}${i}`)} value={c[k] ?? ''} onChange={e => setColliField(i, k, e.target.value)} /></div>
              ))}
              <div className="vw"><label htmlFor={`cv${i}`}>Volum m³</label><input id={`cv${i}`} type="number" min={0} step="0.01" inputMode="decimal" className={cls(`cvolume_m3${i}`)} value={c.volume_m3} onChange={e => setColliField(i, 'volume_m3', e.target.value)} /></div>
              <div className="vw"><label htmlFor={`cw${i}`}>Vekt kg <b>*</b></label><input id={`cw${i}`} type="number" min={0} step="0.1" inputMode="decimal" className={cls(`cweight_kg${i}`)} value={c.weight_kg} onChange={e => setColliField(i, 'weight_kg', e.target.value)} /></div>
              <div className="lt">{[
                q > 1 ? `${num(q * (Number(c.volume_m3) || 0), 2)} m³ · ${num(q * (Number(c.weight_kg) || 0), 1)} kg` : '',
                loadMeters(c) ? `${num(q * loadMeters(c), 2)} ldm` : '',
              ].filter(Boolean).join(' · ')}</div>
              <button type="button" className="x" aria-label="Fjern linje" disabled={colli.length < 2} onClick={() => setColli(cs => cs.filter((_, j) => j !== i))}>×</button>
            </div>
          )
        })}
        <button type="button" className="ghost" onClick={() => setColli(cs => [...cs, blankColli()])}>+ Legg til kollilinje</button>
        <div className="sum">
          <div><span>Kolli</span>{num(t.n)}</div><div><span>Totalt volum</span>{num(t.v, 2)} m³</div><div><span>Lastemeter</span>{num(t.ldm, 2)} ldm</div><div><span>Total vekt</span>{num(t.w, 1)} kg</div>
        </div>
      </div>

      <div className="sheet">
        <h2>Dokumenter <small>CMR, pakkliste, bilder, PDF</small></h2>
        <div className={'drop' + (over ? ' over' : '')} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
          onDrop={e => { e.preventDefault(); setOver(false); addFiles(e.dataTransfer.files) }}>
          <p style={{ margin: '0 0 8px' }}>Slipp filer her eller</p>
          <label htmlFor="fileIn" style={{ display: 'inline-block' }}><span className="pill" style={{ cursor: 'pointer', padding: '10px 18px', fontSize: 15 }}>Velg filer</span></label>
          <input type="file" id="fileIn" multiple style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} onChange={e => { if (e.target.files) addFiles(e.target.files); e.target.value = '' }} />
        </div>
        <ul className="files">
          {docs.map(d => (
            <li key={d.id}><a href="#" onClick={e => { e.preventDefault(); openDoc(d) }}>{d.name}</a><small>{fileSize(d.size_bytes)}</small>
              <button type="button" className="x" aria-label={'Slett ' + d.name} onClick={() => deleteDoc(d)}>×</button></li>
          ))}
          {pending.map((p, i) => (
            <li key={'p' + i}><span style={{ flex: 1 }}>{p.name}</span><small>{fileSize(p.size)} · lastes opp ved lagring</small>
              <button type="button" className="x" aria-label={'Fjern ' + p.name} onClick={() => setPending(ps => ps.filter((_, j) => j !== i))}>×</button></li>
          ))}
        </ul>
      </div>

      {editing && events.length > 0 && (
        <div className="sheet">
          <h2>Historikk <small>Status fra kontoret og sjåførappen</small></h2>
          <ul className="files">
            {events.map(ev => {
              const d = drivers.find(x => x.id === ev.created_by)
              return (
                <li key={ev.id}>
                  <span style={{ flex: 1 }}><strong>{ev.type.startsWith('status:') ? statusLabel(ev.type.slice(7) as Status) : ev.type === 'deviation' ? 'Avvik' : ev.type === 'deviation_resolved' ? 'Avvik løst' : ev.type === 'customer_booked' ? 'Bestilt av kunden' : ev.type === 'customer_cancelled' ? 'Kansellert av kunden' : ev.type}</strong>
                    {d && <> · sjåfør {d.full_name || d.email}</>}{ev.note && <> · {ev.note}</>}</span>
                  <small>{new Date(ev.created_at).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' })}</small>
                </li>
              )
            })}
          </ul>
        </div>
      )}

      <div className="sheet">
        <h2>Transportør og pris</h2>
        <div className="money">
          <div>
            <label htmlFor="carrier_id">Sjåfør / transportfirma {!driverId && <b>*</b>}</label>
            <select id="carrier_id" className={cls('carrier_id')} value={f.carrier_id} onChange={e => setFv('carrier_id', e.target.value)}>
              <option value="">Velg transportør…</option>
              {carriers.map(c => <option key={c.id} value={c.id}>{c.name}{c.contact_person ? ' – ' + c.contact_person : ''}</option>)}
            </select>
            <button type="button" className="ghost" style={{ padding: 0 }} onClick={() => setNewCarrier(true)}>+ Ny transportør</button>
          </div>
          <div>
            <label htmlFor="driver_id">Egen sjåfør (får oppdraget i sjåførappen)</label>
            <select id="driver_id" value={driverId} onChange={e => {
              const v = e.target.value; setDriverId(v); clearBad('carrier_id')
              const c = drivers.find(d => d.id === v)?.carrier_id
              if (c && !f.carrier_id) setFv('carrier_id', c)
            }}>
              <option value="">{drivers.length ? 'Ingen sjåfør i appen' : 'Ingen sjåfører ennå (gi rollen under Brukere)'}</option>
              {drivers.map(d => <option key={d.id} value={d.id}>{d.full_name || d.email}</option>)}
            </select>
          </div>
          <div><label htmlFor="price_customer">Avtalt pris til kunde (NOK eks. mva) <b>*</b></label>
            <input id="price_customer" type="number" min={0} step={1} inputMode="decimal" className={cls('price_customer')} value={f.price_customer} onChange={e => setFv('price_customer', e.target.value)} /></div>
          <div><label htmlFor="price_carrier">Avtalt pris til transportør (NOK eks. mva) <b>*</b></label>
            <input id="price_carrier" type="number" min={0} step={1} inputMode="decimal" className={cls('price_carrier')} value={f.price_carrier} onChange={e => setFv('price_carrier', e.target.value)} /></div>
          <label className="chk"><input type="checkbox" checked={vatFree} onChange={e => setVatFree(e.target.checked)} /> Momsfri importfrakt</label>
          <div><label htmlFor="invoice_text">Fakturatekst (det kunden ser på fakturalinjen)</label>
            <input id="invoice_text" maxLength={120} placeholder="F.eks. Fortolling av sending. Tom: standardteksten ved fakturering" value={invoiceText} onChange={e => setInvoiceText(e.target.value)} /></div>
          <div className={'margin' + (margin != null && margin < 0 ? ' neg' : '')}><label>Margin</label>
            <strong>{margin == null ? '–' : nok(margin) + (Number(f.price_customer) ? ` · ${num((margin / Number(f.price_customer)) * 100, 1)} %` : '')}</strong></div>
        </div>
        <div style={{ marginTop: 14 }}><label htmlFor="notes">Beskjed til transportør</label>
          <textarea id="notes" placeholder="Åpningstider, bakløfter, portkode…" value={f.notes} onChange={e => setFv('notes', e.target.value)} /></div>
      </div>

      <div className="bar">
        <span className={'msg ' + (msg.cls ?? '')}>{msg.t} {msg.link && <Link className="link" to={`/ordre/${msg.link}`}>Åpne ordren</Link>}</span>
        {editing && <button type="button" className="ghost" onClick={deleteOrder}>Slett ordre</button>}
        <button type="button" onClick={() => (editing ? nav('/ny') : clearForm())}>{editing ? 'Ny ordre' : 'Tøm'}</button>
        <button type="submit" className="pri" disabled={busy}>{busy ? 'Lagrer…' : editing ? 'Lagre endringer' : 'Book ordre'}</button>
      </div>
    </form>
  )
}
