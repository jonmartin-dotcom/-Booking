import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, NavLink, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { PARTY_FIELDS, dimText, dimVolume, emptyParty, errText, fileSize, fmtDate, loadMeters, num, pickParty, totals } from '../lib/format'
import type { Colli, CustomerAccount, CustomerOrder, DriverDoc, Party, Status } from '../lib/types'
import { Field, useConfirm } from '../ui'

// Kunden ser en enklere status enn kontoret: fakturering er internt og vises som Levert
const STEPS = [
  { id: 'booked', label: 'Mottatt' },
  { id: 'assigned', label: 'Planlagt' },
  { id: 'picked_up', label: 'Hentet' },
  { id: 'delivered', label: 'Levert' },
] as const
const custStatus = (s: Status) => (s === 'ready_to_invoice' || s === 'invoiced' ? 'delivered' : s)
const custLabel = (s: Status) => (s === 'cancelled' ? 'Kansellert' : STEPS.find(x => x.id === custStatus(s))?.label ?? s)
const pillClass = (s: Status) => 'pill ' + custStatus(s)

type Side = 's' | 'r'
const DIMS = ['length_cm', 'width_cm', 'height_cm'] as const
const blankColli = (): Colli => ({ qty: 1, description: '', length_cm: '', width_cm: '', height_cm: '', volume_m3: '', weight_kg: '' })
const optNum = (v: unknown) => (v === '' || v == null ? null : Number(v))
const key = (s: string) => s.trim().toLowerCase()
const safeName = (n: string) => n.replace(/[^\w.\-]+/g, '_')

async function uploadDocs(orderId: string, files: File[]) {
  const failed: string[] = []
  for (const file of files) {
    const path = `${orderId}/${crypto.randomUUID()}-${safeName(file.name)}`
    const up = await supabase.storage.from('documents').upload(path, file, { contentType: file.type || undefined })
    if (up.error) { failed.push(file.name); continue }
    const { error } = await supabase.rpc('customer_add_document', { p_order_id: orderId, p_name: file.name, p_path: path, p_size: file.size, p_content_type: file.type })
    if (error) failed.push(file.name)
  }
  return failed
}

export default function CustomerApp({ email }: { email: string }) {
  const [account, setAccount] = useState<CustomerAccount | null | undefined>(undefined)
  const [orders, setOrders] = useState<CustomerOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    const [a, o] = await Promise.all([
      supabase.from('customer_account').select('*').maybeSingle(),
      supabase.from('customer_orders').select('*').order('created_at', { ascending: false }).limit(1000),
    ])
    setErr(a.error || o.error ? errText(a.error || o.error) : '')
    if (!a.error) setAccount((a.data as CustomerAccount) ?? null)
    if (!o.error) setOrders(o.data as CustomerOrder[])
    setLoading(false)
  }, [])

  useEffect(() => {
    load()
    const onFocus = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onFocus)
    const t = setInterval(onFocus, 30000)
    return () => { document.removeEventListener('visibilitychange', onFocus); clearInterval(t) }
  }, [load])

  const logout = <button type="button" onClick={() => supabase.auth.signOut()}>Logg ut</button>
  if (account === undefined) return <div className="spin">{err ? `Kunne ikke hente kunden: ${err}` : 'Laster…'}</div>
  if (account === null) {
    return (
      <div className="center"><div className="sheet">
        <h2>Venter på tilgang</h2>
        <p>Kontoen {email} er ikke koblet til et firma ennå. Ta kontakt med oss, så ordner vi det.</p>
        {logout}
      </div></div>
    )
  }
  const active = orders.filter(o => !['delivered', 'ready_to_invoice', 'invoiced', 'cancelled'].includes(o.status)).length

  return (
    <>
      <header className="app-header">
        <div className="bar-top">
          <div>
            <h1>Kundeportal</h1>
            <p>{account.company} · bestill transport og følg ordrene dine.</p>
          </div>
          <div className="who"><span>{email}</span>{logout}</div>
        </div>
        <nav>
          <NavLink to="/ny">Ny bestilling</NavLink>
          <NavLink to="/ordre">Mine ordrer <span className="n">{active}</span></NavLink>
        </nav>
      </header>
      <main>
        {err && <div className="warn" style={{ display: 'block' }}>Kunne ikke hente data: {err}</div>}
        <Routes>
          <Route path="/ny" element={<NewOrder account={account} orders={orders} onSaved={load} />} />
          <Route path="/ordre" element={<OrderList orders={orders} loading={loading} />} />
          <Route path="/ordre/:id" element={<OrderView orders={orders} loading={loading} onChanged={load} />} />
          <Route path="*" element={<Navigate to="/ny" replace />} />
        </Routes>
      </main>
    </>
  )
}

function NewOrder({ account, orders, onSaved }: { account: CustomerAccount; orders: CustomerOrder[]; onSaved: () => Promise<void> }) {
  const own = useMemo(() => pickParty(account), [account])
  const [party, setParty] = useState<Record<Side, Party>>({ s: own, r: emptyParty() })
  const [colli, setColli] = useState<Colli[]>([blankColli()])
  const [f, setF] = useState({ pickup_date: '', delivery_date: '', notes: '' })
  const [pending, setPending] = useState<File[]>([])
  const [bad, setBad] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState<{ t: string; cls?: string; link?: string }>({ t: 'Felt merket * må fylles ut.' })
  const [busy, setBusy] = useState(false)

  // Adresser kunden har brukt før, så de kan velges igjen
  const known = useMemo(() => {
    const m = new Map<string, Party>([[key(own.company), own]])
    for (const o of orders) for (const p of [o.sender, o.receiver]) if (p?.company && !m.has(key(p.company))) m.set(key(p.company), pickParty(p))
    return m
  }, [orders, own])

  const clearBad = (k: string) => setBad(b => { if (!b.has(k)) return b; const n = new Set(b); n.delete(k); return n })
  const setPartyField = (side: Side, k: keyof Party, v: string) => {
    const hit = k === 'company' ? known.get(key(v)) : undefined
    setParty(p => ({ ...p, [side]: hit ? { ...hit } : { ...p[side], [k]: v } }))
    if (hit) setBad(b => new Set([...b].filter(x => !x.startsWith(side)))); else clearBad(side + k)
  }
  const setColliField = (i: number, k: keyof Colli, v: string) => {
    setColli(cs => cs.map((c, j) => {
      if (j !== i) return c
      const n = { ...c, [k]: v }
      if ((DIMS as readonly string[]).includes(k)) { const vol = dimVolume(n); if (vol != null) n.volume_m3 = String(vol) }
      return n
    }))
    clearBad(`c${k}${i}`)
  }
  const t = totals(colli)

  function validate() {
    const b = new Set<string>()
    for (const side of ['s', 'r'] as Side[]) for (const pf of PARTY_FIELDS) if (pf.required && !party[side][pf.key].trim()) b.add(side + pf.key)
    colli.forEach((c, i) => {
      if (!(Number(c.qty) >= 1)) b.add(`cqty${i}`)
      if (c.weight_kg === '' || !(Number(c.weight_kg) >= 0)) b.add(`cweight_kg${i}`)
      for (const k of ['volume_m3', ...DIMS] as const) if (c[k] !== '' && c[k] != null && !(Number(c[k]) >= 0)) b.add(`c${k}${i}`)
    })
    setBad(b)
    if (b.size) {
      setMsg({ t: `${b.size} felt må fylles ut.`, cls: 'err' })
      setTimeout(() => document.querySelector<HTMLElement>('.bad')?.focus(), 0)
    }
    return b.size === 0
  }

  function clear() {
    setParty({ s: own, r: emptyParty() }); setColli([blankColli()]); setF({ pickup_date: '', delivery_date: '', notes: '' })
    setPending([]); setBad(new Set())
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!validate()) return
    setBusy(true)
    try {
      const rows = colli.map(c => ({ qty: Number(c.qty), description: c.description.trim(), volume_m3: Number(c.volume_m3) || 0, weight_kg: Number(c.weight_kg), length_cm: optNum(c.length_cm), width_cm: optNum(c.width_cm), height_cm: optNum(c.height_cm) }))
      const { data, error } = await supabase.rpc('customer_create_order', { p_order: { ...f, sender: party.s, receiver: party.r }, p_colli: rows })
      if (error) throw error
      const saved = data as { id: string; order_no: string }
      const failed = pending.length ? await uploadDocs(saved.id, pending) : []
      await onSaved()
      clear()
      const note = failed.length ? ` Disse filene ble ikke lastet opp: ${failed.join(', ')}.` : ''
      setMsg({ t: `Takk! Bestilling ${saved.order_no} er mottatt.${note}`, cls: failed.length ? 'err' : 'good', link: saved.id })
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (err) {
      setMsg({ t: 'Kunne ikke sende bestillingen: ' + errText(err), cls: 'err' })
    }
    setBusy(false)
  }

  const cls = (k: string) => (bad.has(k) ? 'bad' : undefined)
  return (
    <form onSubmit={submit} noValidate>
      {msg.link && <div className="warn" style={{ display: 'block' }}>{msg.t} <Link className="link" to={`/ordre/${msg.link}`}>Følg ordren</Link></div>}
      <div className="sheet">
        <h2>Ny bestilling <small>Vi bekrefter og planlegger transporten så snart vi har sett på den.</small></h2>
        <div className="two">
          {(['s', 'r'] as Side[]).map(side => (
            <div className="party" key={side}>
              <h3>{side === 's' ? 'Avsender' : 'Mottaker'} <small className="note" style={{ margin: 0 }}>{side === 's' ? 'Hentes hos' : 'Leveres til'}</small></h3>
              <div className="row" style={{ marginBottom: 8, justifyContent: 'flex-start' }}>
                <button type="button" className="ghost" style={{ padding: 0 }} onClick={() => setParty(p => ({ ...p, [side]: { ...own } }))}>Bruk vår adresse</button>
                {side === 'r' && <button type="button" className="ghost" style={{ padding: 0 }} onClick={() => setParty(p => ({ s: p.r, r: p.s }))}>Bytt avsender og mottaker</button>}
              </div>
              <div className="grid">
                {PARTY_FIELDS.map(pf => (
                  <Field key={pf.key} id={'k' + side + '_' + pf.key} label={pf.label} required={pf.required} span={pf.span}>
                    <input id={'k' + side + '_' + pf.key} type={pf.type ?? 'text'} className={cls(side + pf.key)} value={party[side][pf.key]}
                      list={pf.key === 'company' ? 'known' : undefined} autoComplete={pf.key === 'company' ? 'off' : undefined}
                      onChange={e => setPartyField(side, pf.key, e.target.value)} />
                  </Field>
                ))}
              </div>
            </div>
          ))}
        </div>
        <datalist id="known">{[...known.values()].map(p => <option key={p.company} value={p.company} />)}</datalist>
        <div className="grid" style={{ marginTop: 14 }}>
          <Field id="k_pickup" label="Ønsket hentedato" span={3}><input id="k_pickup" type="date" value={f.pickup_date} onChange={e => setF(x => ({ ...x, pickup_date: e.target.value }))} /></Field>
          <Field id="k_delivery" label="Ønsket levering" span={3}><input id="k_delivery" type="date" value={f.delivery_date} onChange={e => setF(x => ({ ...x, delivery_date: e.target.value }))} /></Field>
        </div>
      </div>

      <div className="sheet">
        <h2>Gods <small>Mål, volum og vekt er per kolli. Fyll inn L × B × H, så regnes volum og lastemeter ut.</small></h2>
        {colli.map((c, i) => {
          const q = Number(c.qty) || 0
          return (
            <div className="colli" key={i}>
              <div><label htmlFor={`kq${i}`}>Antall</label><input id={`kq${i}`} type="number" min={1} step={1} className={cls(`cqty${i}`)} value={c.qty} onChange={e => setColliField(i, 'qty', e.target.value)} /></div>
              <div className="d"><label htmlFor={`kd${i}`}>Beskrivelse</label><input id={`kd${i}`} placeholder="Pall, kasse, kolli…" value={c.description} onChange={e => setColliField(i, 'description', e.target.value)} /></div>
              {DIMS.map((k, n) => (
                <div key={k} className="dm"><label htmlFor={`k${k}${i}`}>{['L', 'B', 'H'][n]} cm</label><input id={`k${k}${i}`} type="number" min={0} step="1" inputMode="decimal" className={cls(`c${k}${i}`)} value={c[k] ?? ''} onChange={e => setColliField(i, k, e.target.value)} /></div>
              ))}
              <div className="vw"><label htmlFor={`kv${i}`}>Volum m³</label><input id={`kv${i}`} type="number" min={0} step="0.01" inputMode="decimal" className={cls(`cvolume_m3${i}`)} value={c.volume_m3} onChange={e => setColliField(i, 'volume_m3', e.target.value)} /></div>
              <div className="vw"><label htmlFor={`kw${i}`}>Vekt kg <b>*</b></label><input id={`kw${i}`} type="number" min={0} step="0.1" inputMode="decimal" className={cls(`cweight_kg${i}`)} value={c.weight_kg} onChange={e => setColliField(i, 'weight_kg', e.target.value)} /></div>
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
        <h2>Beskjed og dokumenter <small>CMR, pakkliste, bilder, PDF</small></h2>
        <label htmlFor="k_notes">Beskjed til oss</label>
        <textarea id="k_notes" placeholder="Åpningstider, bakløfter, portkode, referanser…" value={f.notes} onChange={e => setF(x => ({ ...x, notes: e.target.value }))} />
        <div style={{ marginTop: 12 }}>
          <label htmlFor="k_files" style={{ display: 'inline-block' }}><span className="pill" style={{ cursor: 'pointer', padding: '10px 18px', fontSize: 15 }}>Legg ved filer</span></label>
          <input type="file" id="k_files" multiple style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} onChange={e => { const l = e.target.files; if (l) setPending(p => [...p, ...Array.from(l)]); e.target.value = '' }} />
        </div>
        <ul className="files">
          {pending.map((p, i) => (
            <li key={i}><span style={{ flex: 1 }}>{p.name}</span><small>{fileSize(p.size)} · lastes opp når du sender</small>
              <button type="button" className="x" aria-label={'Fjern ' + p.name} onClick={() => setPending(ps => ps.filter((_, j) => j !== i))}>×</button></li>
          ))}
        </ul>
      </div>

      <div className="bar">
        <span className={'msg ' + (msg.cls ?? '')}>{msg.t} {msg.link && <Link className="link" to={`/ordre/${msg.link}`}>Følg ordren</Link>}</span>
        <button type="button" onClick={clear}>Tøm</button>
        <button type="submit" className="pri" disabled={busy}>{busy ? 'Sender…' : 'Send bestilling'}</button>
      </div>
    </form>
  )
}

function OrderList({ orders, loading }: { orders: CustomerOrder[]; loading: boolean }) {
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [st, setSt] = useState('')
  const ql = q.trim().toLowerCase()
  const list = orders.filter(o => (!st || (st === 'open' ? !['delivered', 'cancelled'].includes(custStatus(o.status)) : custStatus(o.status) === st))
    && (!ql || JSON.stringify([o.order_no, o.sender, o.receiver]).toLowerCase().includes(ql)))
  return (
    <div className="sheet">
      <h2>Mine ordrer <small>{list.length ? `${list.length} vist` : ''}</small></h2>
      <div className="tools">
        <input type="search" placeholder="Søk firma, sted, referanse, ordrenr." aria-label="Søk i ordrer" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Filtrer på status" value={st} onChange={e => setSt(e.target.value)}>
          <option value="">Alle</option>
          <option value="open">Ikke levert</option>
          {STEPS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
          <option value="cancelled">Kansellert</option>
        </select>
      </div>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Ordre</th><th>Fra</th><th>Til</th><th>Henting</th><th>Levering</th><th className="num">Kolli / kg</th><th>Status</th></tr></thead>
          <tbody>
            {list.map(o => {
              const t = totals(o.colli)
              return (
                <tr key={o.id} onClick={() => nav(`/ordre/${o.id}`)}>
                  <td data-l="Ordre"><strong>{o.order_no}</strong><small>Bestilt {fmtDate(o.created_at)}</small></td>
                  <td data-l="Fra">{o.sender?.company}<small>{o.sender?.zip} {o.sender?.city}</small></td>
                  <td data-l="Til">{o.receiver?.company}<small>{o.receiver?.zip} {o.receiver?.city}</small></td>
                  <td data-l="Henting">{fmtDate(o.pickup_date) || '–'}</td>
                  <td data-l="Levering">{fmtDate(o.promised_date || o.delivery_date) || '–'}</td>
                  <td data-l="Kolli / kg" className="num">{num(t.n)} / {num(t.w, 1)}</td>
                  <td data-l="Status"><span className={pillClass(o.status)}>{custLabel(o.status)}</span></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!list.length && <div className="empty">{loading ? 'Laster…' : orders.length ? 'Ingen ordrer passer søket.' : <>Ingen ordrer ennå. <Link className="link" to="/ny">Bestill transport</Link></>}</div>}
    </div>
  )
}

function OrderView({ orders, loading, onChanged }: { orders: CustomerOrder[]; loading: boolean; onChanged: () => Promise<void> }) {
  const { id } = useParams()
  const o = orders.find(x => x.id === id)
  const confirm = useConfirm()
  const [msg, setMsg] = useState<{ t: string; cls?: string }>({ t: '' })
  const [busy, setBusy] = useState(false)

  if (!o) return <div className="sheet">{loading ? 'Laster…' : <>Fant ikke ordren. <Link className="link" to="/ordre">Til ordrelisten</Link></>}</div>

  const cur = custStatus(o.status)
  const reached = (s: string) => o.history.filter(h => custStatus(h.status) === s).map(h => h.at).pop()
  const curIdx = STEPS.findIndex(s => s.id === cur)
  const t = totals(o.colli)
  const fmtTs = (s?: string) => (s ? new Date(s).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' }) : '')

  async function openDoc(d: DriverDoc) {
    const { data, error } = await supabase.storage.from('documents').createSignedUrl(d.storage_path, 300)
    if (error || !data) { setMsg({ t: 'Kunne ikke åpne filen.', cls: 'err' }); return }
    window.open(data.signedUrl, '_blank', 'noopener')
  }
  async function addFiles(list: FileList) {
    setBusy(true)
    const failed = await uploadDocs(o!.id, Array.from(list))
    await onChanged()
    setMsg(failed.length ? { t: `Disse filene ble ikke lastet opp: ${failed.join(', ')}.`, cls: 'err' } : { t: 'Filene er lagt ved.', cls: 'good' })
    setBusy(false)
  }
  async function cancel() {
    if (!(await confirm.ask(`Kansellere ordre ${o!.order_no}?`, 'Kanseller ordren'))) return
    const { error } = await supabase.rpc('customer_cancel_order', { p_order_id: o!.id })
    await onChanged()
    setMsg(error ? { t: errText(error), cls: 'err' } : { t: 'Ordren er kansellert.', cls: 'good' })
  }
  const docLabel = (d: DriverDoc) => (d.kind === 'pod' ? 'Leveringsbevis' : d.kind === 'photo' ? 'Bilde' : 'Dokument')

  return (
    <>
      {confirm.node}
      <div className="sheet">
        <h2><span>Ordre {o.order_no}</span> <small>Bestilt {fmtTs(o.created_at)}</small></h2>
        {o.status === 'cancelled'
          ? <p><span className="pill cancelled">Kansellert</span> {fmtTs(reached('cancelled'))}</p>
          : (
            <ol className="steps">
              {STEPS.map((s, i) => (
                <li key={s.id} className={i <= curIdx ? 'on' : ''}>
                  <strong>{s.label}</strong><small>{i <= curIdx ? fmtTs(reached(s.id)) : ''}</small>
                </li>
              ))}
            </ol>
          )}
        <div className="two" style={{ marginTop: 14 }}>
          {([['Avsender', 'Hentes hos', o.sender, o.pickup_date], ['Mottaker', 'Leveres til', o.receiver, o.promised_date || o.delivery_date]] as const).map(([h, sub, p, d]) => (
            <div className="party" key={h}>
              <h3>{h} <small className="note" style={{ margin: 0 }}>{sub}{d ? ' ' + fmtDate(d) : ''}</small></h3>
              <div><strong>{p.company}</strong></div>
              <div>{p.address}</div>
              <div>{[p.zip, p.city].filter(Boolean).join(' ')}{p.country && !/^(norge|norway)$/i.test(p.country) ? ', ' + p.country : ''}</div>
              {(p.contact_person || p.phone || p.email) && <div className="note" style={{ margin: '6px 0 0' }}>{[p.contact_person, p.phone, p.email].filter(Boolean).join(' · ')}</div>}
              {p.reference && <div className="note" style={{ margin: 0 }}>Referanse: {p.reference}</div>}
            </div>
          ))}
        </div>
      </div>

      <div className="sheet">
        <h2>Gods</h2>
        <div className="scroll">
          <table>
            <thead><tr><th className="num">Antall</th><th>Beskrivelse</th><th>Mål</th><th className="num">Volum</th><th className="num">Vekt</th></tr></thead>
            <tbody>
              {o.colli.map((c, i) => (
                <tr key={i} style={{ cursor: 'default' }}>
                  <td className="num">{num(Number(c.qty))}</td><td>{c.description || '–'}</td><td>{dimText(c) || '–'}</td>
                  <td className="num">{num(Number(c.volume_m3), 2)} m³</td><td className="num">{num(Number(c.weight_kg), 1)} kg</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="sum">
          <div><span>Kolli</span>{num(t.n)}</div><div><span>Totalt volum</span>{num(t.v, 2)} m³</div><div><span>Lastemeter</span>{num(t.ldm, 2)} ldm</div><div><span>Total vekt</span>{num(t.w, 1)} kg</div>
        </div>
        {o.notes && <p className="note" style={{ marginTop: 12 }}>Beskjed: {o.notes}</p>}
      </div>

      <div className="sheet">
        <h2>Dokumenter <small>Dine vedlegg og leveringsbevis</small></h2>
        <ul className="files">
          {o.documents.map(d => (
            <li key={d.id}><a href="#" onClick={e => { e.preventDefault(); openDoc(d) }}>{d.name}</a><small>{docLabel(d)} · {fileSize(d.size_bytes)}</small></li>
          ))}
        </ul>
        {!o.documents.length && <p className="note">Ingen dokumenter ennå.</p>}
        {o.status !== 'cancelled' && (
          <>
            <label htmlFor="k_more" style={{ display: 'inline-block' }}><span className="pill" style={{ cursor: 'pointer', padding: '8px 16px' }}>{busy ? 'Laster opp…' : 'Legg ved filer'}</span></label>
            <input type="file" id="k_more" multiple disabled={busy} style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} onChange={e => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = '' }} />
          </>
        )}
      </div>

      <div className="bar">
        <span className={'msg ' + (msg.cls ?? '')}>{msg.t || (o.status === 'booked' ? 'Du kan kansellere til vi har planlagt transporten. Ring oss for andre endringer.' : '')}</span>
        <Link className="link" to="/ordre">Alle ordrer</Link>
        {o.status === 'booked' && <button type="button" onClick={cancel}>Kanseller ordren</button>}
      </div>
    </>
  )
}
