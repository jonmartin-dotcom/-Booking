import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, Navigate, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { dimText, errText, fmtDay, iso, num, statusLabel, totals } from '../lib/format'
import type { DriverDoc, DriverOrder, Party, Profile } from '../lib/types'
import { useConfirm } from '../ui'
import { DeliverSheet, DeviationSheet, PickupSheet } from './Report'
import { allJobs, discard, onQueueChange, startAutoFlush, type Job } from './queue'
import { fmtWindow } from '../lib/route'

// Order and time window the office planned for each stop: key «order id|pickup» or «order id|delivery»
type RouteStop = { order_id: string; kind: 'pickup' | 'delivery'; day: string; seq: number; window_from: string | null; window_to: string | null }
type RouteMap = Record<string, RouteStop>
const nextKind = (o: DriverOrder) => (o.status === 'picked_up' ? 'delivery' : 'pickup')
// The planned stop counts only while it is for the day the step happens
const planned = (r: RouteMap, o: DriverOrder, kind: 'pickup' | 'delivery') => {
  const x = r[o.id + '|' + kind]
  const d = kind === 'pickup' ? o.pickup_date : o.delivery_date || o.promised_date
  return x && x.day === d ? x : undefined
}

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
  const [jobs, setJobs] = useState<Job[]>([])
  const [route, setRoute] = useState<RouteMap>({})

  const load = useCallback(async () => {
    const [{ data, error }, rs] = await Promise.all([
      supabase.from('driver_orders').select('*'),
      supabase.from('driver_route_stops').select('*'),
    ])
    // Route plan is optional: older databases without it still show the list
    if (!rs.error) {
      const m: RouteMap = {}
      for (const r of rs.data as RouteStop[]) m[r.order_id + '|' + r.kind] = r
      setRoute(m)
      try { localStorage.setItem('driver-route', JSON.stringify(m)) } catch { /* full */ }
    }
    if (error) setErr(navigator.onLine ? errText(error) : 'Ingen nett. Viser sist hentede oppdrag.')
    else {
      setErr(''); setOrders(data as DriverOrder[])
      try { localStorage.setItem('driver-orders', JSON.stringify(data)) } catch { /* full */ }
    }
    setLoading(false)
  }, [])

  // Show the last list straight away (also without network), then refresh
  useEffect(() => {
    try { const c = localStorage.getItem('driver-orders'); if (c) { setOrders(JSON.parse(c)); setLoading(false) } } catch { /* ignore */ }
    try { const r = localStorage.getItem('driver-route'); if (r) setRoute(JSON.parse(r)) } catch { /* ignore */ }
  }, [])

  // Outbox: keep sending saved reports, and reload when something has gone through
  useEffect(() => {
    let prev = -1
    const sync = () => allJobs().then(j => {
      setJobs(j)
      if (prev !== -1 && j.length < prev) load()
      prev = j.length
    })
    const off = onQueueChange(sync)
    sync(); startAutoFlush()
    return off
  }, [load])

  // What the driver has reported but not yet sent is shown as already done
  const shown = useMemo(() => orders.map(o => {
    let x = o
    for (const j of jobs) {
      if (j.orderId !== o.id || j.error) continue
      x = { ...x, pending: true }
      if (j.action.type === 'status') x = { ...x, status: j.action.status, ...(j.action.status === 'delivered' ? { delivered_at: j.createdAt, deviation: '' } : j.action.status === 'picked_up' ? { picked_up_at: j.createdAt } : {}) }
      else x = { ...x, deviation: [j.action.reason, j.action.note].filter(Boolean).join(': '), deviation_at: j.createdAt }
    }
    return x
  }), [orders, jobs])
  const waiting = jobs.filter(j => !j.error)
  const failed = jobs.filter(j => j.error)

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
      {err && <p className="msg err drv-pad">{err.startsWith('Ingen nett') ? err : 'Kunne ikke hente oppdrag: ' + err}</p>}
      {waiting.length > 0 && <p className="drv-outbox">{waiting.length === 1 ? '1 melding' : `${waiting.length} meldinger`} venter på nett og sendes automatisk.</p>}
      {failed.map(j => (
        <p key={j.id} className="drv-outbox err">Kunne ikke sende for {j.orderNo}: {j.error}
          <button type="button" className="ghost" onClick={() => discard(j.id)}>Fjern</button></p>
      ))}
      <Routes>
        <Route path="/" element={<List orders={shown} route={route} loading={loading} reload={load} />} />
        <Route path="/oppdrag/:id" element={<Detail orders={shown} route={route} loading={loading} reload={load} />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  )
}

function List({ orders, route, loading, reload }: { orders: DriverOrder[]; route: RouteMap; loading: boolean; reload: () => Promise<void> }) {
  const [tab, setTab] = useState<'active' | 'done'>('active')
  // Within a day: the order the office planned, then the rest
  const seq = (o: DriverOrder) => planned(route, o, nextKind(o))?.seq ?? 9999
  const active = useMemo(() => orders.filter(o => !isDone(o)).sort((a, b) => (nextDate(a) || '9999').localeCompare(nextDate(b) || '9999') || seq(a) - seq(b) || a.order_no.localeCompare(b.order_no)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [orders, route])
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
          {list.map(o => <OrderCard key={o.id} o={o} stop={planned(route, o, nextKind(o))} />)}
        </section>
      ))}
      {tab === 'done' && done.map(o => <OrderCard key={o.id} o={o} />)}
      {!(tab === 'active' ? active : done).length && (
        <div className="empty">{loading ? 'Laster…' : tab === 'active' ? 'Ingen oppdrag akkurat nå. Nye oppdrag dukker opp her når kontoret tildeler dem.' : 'Ingen leverte oppdrag ennå.'}</div>
      )}
    </main>
  )
}

function OrderCard({ o, stop }: { o: DriverOrder; stop?: RouteStop }) {
  const t = totals(o.colli)
  const next = pickedUp(o) ? o.receiver : o.sender
  return (
    <Link to={`/oppdrag/${o.id}`} className={'drv-card ' + (isDone(o) ? 'done' : pickedUp(o) ? 'D' : 'P')}>
      <div className="drv-card-top">
        <span className="tag">{isDone(o) ? 'Levert' : pickedUp(o) ? 'Skal leveres' : 'Skal hentes'}</span>
        <strong>{o.order_no}</strong>
      </div>
      {stop && !isDone(o) && <small className="drv-when">Stopp {stop.seq + 1}{stop.window_from ? ` · ca. ${fmtWindow(stop.window_from, stop.window_to)}` : ''}</small>}
      <div className="drv-card-co">{next?.company}</div>
      <div className="drv-card-addr">{oneLine(next)}</div>
      <small>{o.sender?.city} → {o.receiver?.city} · {num(t.n)} kolli · {num(t.w, 1)} kg</small>
      {isDone(o) && o.delivered_at && <small>Levert {fmtTime(o.delivered_at)}</small>}
      {o.deviation && !isDone(o) && <small className="drv-dev">Avvik: {o.deviation}</small>}
      {o.pending && <small className="drv-pend">Venter på nett</small>}
    </Link>
  )
}

function Stop({ kind, p, date, at, stop }: { kind: 'P' | 'D'; p: Party; date: string | null; at: string | null; stop?: RouteStop }) {
  const q = encodeURIComponent(oneLine(p) || p.company)
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
  return (
    <section className={'drv-stop ' + kind}>
      <span className="tag">{kind === 'P' ? 'Henting' : 'Levering'}{date ? ' · ' + fmtDay(date) : ''}</span>
      <h3>{p.company}</h3>
      <p>{oneLine(p)}</p>
      {stop?.window_from && !at && <p className="drv-when">Stopp {stop.seq + 1} · tidsvindu {fmtWindow(stop.window_from, stop.window_to)}</p>}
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

function Detail({ orders, route, loading, reload }: { orders: DriverOrder[]; route: RouteMap; loading: boolean; reload: () => Promise<void> }) {
  const { id } = useParams()
  const nav = useNavigate()
  const o = orders.find(x => x.id === id)
  const [sheet, setSheet] = useState<'pickup' | 'deliver' | 'deviation' | null>(null)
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
  const done = (text: string) => async (extra: string) => { setSheet(null); setMsg(text + extra); await reload(); window.scrollTo({ top: 0 }) }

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
      {o.deviation && !isDone(o) && <section className="drv-box drv-devbox"><h3>Avvik meldt <small>{fmtTime(o.deviation_at)}</small></h3><p>{o.deviation}</p></section>}

      <Stop kind="P" p={o.sender} date={o.pickup_date} at={o.picked_up_at} stop={planned(route, o, 'pickup')} />
      <Stop kind="D" p={o.receiver} date={o.delivery_date || o.promised_date} at={o.delivered_at} stop={planned(route, o, 'delivery')} />

      <section className="drv-box">
        <h3>Gods <small>{num(t.n)} kolli · {num(t.v, 2)} m³{t.ldm ? ` · ${num(t.ldm, 2)} ldm` : ''} · {num(t.w, 1)} kg</small></h3>
        <ul className="drv-colli">
          {o.colli.map((c, i) => <li key={i}><strong>{num(Number(c.qty))} ×</strong> {c.description || 'Kolli'} <small>{[dimText(c), `${num(Number(c.weight_kg), 1)} kg`, `${num(Number(c.volume_m3), 2)} m³`].filter(Boolean).join(' · ')} per stk</small></li>)}
        </ul>
      </section>

      {o.notes && <section className="drv-box drv-note"><h3>Beskjed fra kontoret</h3><p>{o.notes}</p></section>}
      {docs(['document']).length > 0 && <section className="drv-box"><h3>Dokumenter</h3>{docList(docs(['document']))}</section>}
      {docs(['pod', 'photo']).length > 0 && <section className="drv-box"><h3>Leveringsbevis og bilder</h3>{docList(docs(['pod', 'photo']))}</section>}

      <div className="drv-bar">
        {!isDone(o) && !pickedUp(o) && <button type="button" className="pri" onClick={() => setSheet('pickup')}>Bekreft henting</button>}
        {pickedUp(o) && <button type="button" className="pri" onClick={() => setSheet('deliver')}>Bekreft levering</button>}
        {!isDone(o) && <button type="button" onClick={() => setSheet('deviation')}>Avvik</button>}
        {(pickedUp(o) || o.status === 'delivered') && !o.pending && <button type="button" onClick={undo}>Angre</button>}
        {office && <span className="drv-mute">Levert og overført til fakturering.</span>}
      </div>

      {sheet === 'pickup' && <PickupSheet order={o} onClose={() => setSheet(null)} onDone={done('Henting registrert.')} />}
      {sheet === 'deliver' && <DeliverSheet order={o} onClose={() => setSheet(null)} onDone={done('Levering registrert. Takk!')} />}
      {sheet === 'deviation' && <DeviationSheet order={o} onClose={() => setSheet(null)} onDone={done('Avvik meldt til kontoret.')} />}
    </main>
  )
}
