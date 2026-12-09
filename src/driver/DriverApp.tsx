import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { errText, fmtDay, iso, num, statusLabel, totals } from '../lib/format'
import type { DriverDoc, DriverOrder, Party, Profile } from '../lib/types'
import { useConfirm } from '../ui'
import { DeliverSheet, PickupSheet } from './Report'

const DONE = new Set(['delivered', 'ready_to_invoice', 'invoiced'])
const isDone = (o: DriverOrder) => DONE.has(o.status)
const pickedUp = (o: DriverOrder) => o.status === 'picked_up'
// The date the next step happens: pickup until collected, then delivery
const nextDate = (o: DriverOrder) => (pickedUp(o) ? o.delivery_date || o.promised_date || o.pickup_date : o.pickup_date) ?? ''

const fmtTime = (s: string | null) => (s ? new Date(s).toLocaleString('nb-NO', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const oneLine = (p: Party) => [p.address, [p.zip, p.city].filter(Boolean).join(' '), p.country && !/^(norge|norway)$/i.test(p.country) ? p.country : ''].filter(Boolean).join(', ')

function dayTitle(d: string) {
  if (!d) return 'Uten dato'
  const t = new Date(); const today = iso(t)
  t.setDate(t.getDate() + 1); const tomorrow = iso(t)
  if (d < today) return 'Forsinket'
  if (d === today) return 'I dag'
  if (d === tomorrow) return 'I morgen'
  return fmtDay(d)
}

export default function DriverApp({ profile, email }: { profile: Profile; email: string }) {
  const [orders, setOrders] = useState<DriverOrder[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('driver_orders').select('*')
    if (error) setErr(errText(error))
    else { setErr(''); setOrders(data as DriverOrder[]) }
    setLoading(false)
  }, [])

  useEffect(() => {
    load()
    const onFocus = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onFocus)
    const t = setInterval(onFocus, 30000)
    return () => { document.removeEventListener('visibilitychange', onFocus); clearInterval(t) }
  }, [load])

  return (
    <div className="drv">
      <header className="drv-top">
        <Link to="/" className="drv-brand">Mine oppdrag</Link>
        <div className="drv-who">
          <span>{profile.full_name || email}</span>
          <button type="button" onClick={() => supabase.auth.signOut()}>Logg ut</button>
        </div>
      </header>
      {err && <p className="msg err drv-pad">Kunne ikke hente oppdrag: {err}</p>}
      <Routes>
        <Route path="/" element={<List orders={orders} loading={loading} reload={load} />} />
        <Route path="/oppdrag/:id" element={<Detail orders={orders} loading={loading} reload={load} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  )
}

function List({ orders, loading, reload }: { orders: DriverOrder[]; loading: boolean; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<'active' | 'done'>('active')
  const active = useMemo(() => orders.filter(o => !isDone(o)).sort((a, b) => (nextDate(a) || '9999').localeCompare(nextDate(b) || '9999') || a.order_no.localeCompare(b.order_no)), [orders])
  const done = useMemo(() => orders.filter(isDone).sort((a, b) => (b.delivered_at ?? '').localeCompare(a.delivered_at ?? '')).slice(0, 50), [orders])

  const groups: [string, DriverOrder[]][] = []
  for (const o of active) {
    const t = dayTitle(nextDate(o))
    const g = groups.find(x => x[0] === t)
    if (g) g[1].push(o); else groups.push([t, [o]])
  }

  return (
    <main className="drv-main">
      <div className="drv-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'active'} onClick={() => setTab('active')}>Aktive <span>{active.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === 'done'} onClick={() => setTab('done')}>Levert</button>
        <button type="button" className="drv-refresh" aria-label="Oppdater" onClick={() => reload()}>↻</button>
      </div>
      {tab === 'active' && groups.map(([title, list]) => (
        <section key={title}>
          <h2 className={'drv-day' + (title === 'Forsinket' ? ' late' : '')}>{title}</h2>
          {list.map(o => <OrderCard key={o.id} o={o} />)}
        </section>
      ))}
      {tab === 'done' && done.map(o => <OrderCard key={o.id} o={o} />)}
      {!(tab === 'active' ? active : done).length && (
        <div className="empty">{loading ? 'Laster…' : tab === 'active' ? 'Ingen oppdrag akkurat nå. Nye oppdrag dukker opp her når kontoret tildeler dem.' : 'Ingen leverte oppdrag ennå.'}</div>
      )}
    </main>
  )
}

function OrderCard({ o }: { o: DriverOrder }) {
  const t = totals(o.colli)
  const next = pickedUp(o) ? o.receiver : o.sender
  return (
    <Link to={`/oppdrag/${o.id}`} className={'drv-card ' + (isDone(o) ? 'done' : pickedUp(o) ? 'D' : 'P')}>
      <div className="drv-card-top">
        <span className="tag">{isDone(o) ? 'Levert' : pickedUp(o) ? 'Skal leveres' : 'Skal hentes'}</span>
        <strong>{o.order_no}</strong>
      </div>
      <div className="drv-card-co">{next?.company}</div>
      <div className="drv-card-addr">{oneLine(next)}</div>
      <small>{o.sender?.city} → {o.receiver?.city} · {num(t.n)} kolli · {num(t.w, 1)} kg</small>
      {isDone(o) && o.delivered_at && <small>Levert {fmtTime(o.delivered_at)}</small>}
    </Link>
  )
}

function Stop({ kind, p, date, at }: { kind: 'P' | 'D'; p: Party; date: string | null; at: string | null }) {
  const q = encodeURIComponent(oneLine(p) || p.company)
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
  return (
    <section className={'drv-stop ' + kind}>
      <span className="tag">{kind === 'P' ? 'Henting' : 'Levering'}{date ? ' · ' + fmtDay(date) : ''}</span>
      <h3>{p.company}</h3>
      <p>{oneLine(p)}</p>
      {p.contact_person && <p className="drv-mute">Kontakt: {p.contact_person}</p>}
      {p.reference && <p className="drv-mute">Referanse: {p.reference}</p>}
      {at && <p className="drv-ok">{kind === 'P' ? 'Hentet' : 'Levert'} {fmtTime(at)}</p>}
      <div className="drv-actions">
        <a className="drv-btn" href={`https://www.google.com/maps/dir/?api=1&destination=${q}`} target="_blank" rel="noopener">Naviger</a>
        {ios && <a className="drv-btn" href={`https://maps.apple.com/?daddr=${q}`} target="_blank" rel="noopener">Apple Kart</a>}
        {p.phone && <a className="drv-btn" href={`tel:${p.phone.replace(/[^\d+]/g, '')}`}>Ring {p.phone}</a>}
      </div>
    </section>
  )
}

function Detail({ orders, loading, reload }: { orders: DriverOrder[]; loading: boolean; reload: () => Promise<void> }) {
  const { id } = useParams()
  const nav = useNavigate()
  const o = orders.find(x => x.id === id)
  const [sheet, setSheet] = useState<'pickup' | 'deliver' | null>(null)
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [msg, setMsg] = useState('')
  const confirm = useConfirm()
  const paths = (o?.documents ?? []).map(d => d.storage_path).join('|')

  // Signed links up front, so they open from a plain tap (popup blockers stop window.open after await)
  useEffect(() => {
    if (!paths) { setUrls({}); return }
    supabase.storage.from('documents').createSignedUrls(paths.split('|'), 3600).then(({ data }) => {
      const m: Record<string, string> = {}
      for (const r of data ?? []) if (r.path && r.signedUrl) m[r.path] = r.signedUrl
      setUrls(m)
    })
  }, [paths])

  if (!o) return <main className="drv-main"><div className="empty">{loading ? 'Laster…' : <>Fant ikke oppdraget. <Link className="link" to="/">Til oppdragene</Link></>}</div></main>

  const t = totals(o.colli)
  const office = o.status === 'ready_to_invoice' || o.status === 'invoiced'
  async function undo() {
    const back = o!.status === 'delivered' ? 'picked_up' : 'assigned'
    if (!(await confirm.ask(`Angre «${statusLabel(o!.status)}» på ${o!.order_no}?`, 'Angre'))) return
    const { error } = await supabase.rpc('driver_set_status', { p_order_id: o!.id, p_status: back, p_note: 'Angret av sjåfør' })
    setMsg(error ? 'Kunne ikke angre: ' + errText(error) : '')
    await reload()
  }
  const done = async (text: string) => { setSheet(null); setMsg(text); await reload(); window.scrollTo({ top: 0 }) }

  const docs = (k: DriverDoc['kind'][]) => o.documents.filter(d => k.includes(d.kind))
  const docList = (list: DriverDoc[]) => (
    <ul className="files">
      {list.map(d => <li key={d.id}>{urls[d.storage_path] ? <a href={urls[d.storage_path]} target="_blank" rel="noopener">{d.name}</a> : <span style={{ flex: 1 }}>{d.name}</span>}<small>{fmtTime(d.created_at)}</small></li>)}
    </ul>
  )

  return (
    <main className="drv-main">
      {confirm.node}
      <button type="button" className="ghost drv-back" onClick={() => (history.length > 1 ? nav(-1) : nav('/'))}>‹ Oppdrag</button>
      <h2 className="drv-title">{o.order_no} <span className={'pill ' + o.status}>{statusLabel(o.status)}</span></h2>
      {o.promised_date && <p className="drv-mute">Lovet levert {fmtDay(o.promised_date)}</p>}
      {msg && <p className="msg good">{msg}</p>}

      <Stop kind="P" p={o.sender} date={o.pickup_date} at={o.picked_up_at} />
      <Stop kind="D" p={o.receiver} date={o.delivery_date || o.promised_date} at={o.delivered_at} />

      <section className="drv-box">
        <h3>Gods <small>{num(t.n)} kolli · {num(t.v, 2)} m³ · {num(t.w, 1)} kg</small></h3>
        <ul className="drv-colli">
          {o.colli.map((c, i) => <li key={i}><strong>{num(Number(c.qty))} ×</strong> {c.description || 'Kolli'} <small>{num(Number(c.weight_kg), 1)} kg · {num(Number(c.volume_m3), 2)} m³ per stk</small></li>)}
        </ul>
      </section>

      {o.notes && <section className="drv-box drv-note"><h3>Beskjed fra kontoret</h3><p>{o.notes}</p></section>}
      {docs(['document']).length > 0 && <section className="drv-box"><h3>Dokumenter</h3>{docList(docs(['document']))}</section>}
      {docs(['pod', 'photo']).length > 0 && <section className="drv-box"><h3>Leveringsbevis og bilder</h3>{docList(docs(['pod', 'photo']))}</section>}

      <div className="drv-bar">
        {!isDone(o) && !pickedUp(o) && <button type="button" className="pri" onClick={() => setSheet('pickup')}>Bekreft henting</button>}
        {pickedUp(o) && <button type="button" className="pri" onClick={() => setSheet('deliver')}>Bekreft levering</button>}
        {(pickedUp(o) || o.status === 'delivered') && <button type="button" onClick={undo}>Angre</button>}
        {office && <span className="drv-mute">Levert og overført til fakturering.</span>}
      </div>

      {sheet === 'pickup' && <PickupSheet order={o} onClose={() => setSheet(null)} onDone={() => done('Henting registrert.')} />}
      {sheet === 'deliver' && <DeliverSheet order={o} onClose={() => setSheet(null)} onDone={() => done('Levering registrert. Takk!')} />}
    </main>
  )
}
