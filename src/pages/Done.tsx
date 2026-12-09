import { useCallback, useEffect, useMemo, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { errText, fmtDay, iso, monday, nok, num, statusLabel, totals } from '../lib/format'
import type { Order } from '../lib/types'

export const isDone = (o: Order) => o.status === 'delivered' || o.status === 'ready_to_invoice' || o.status === 'invoiced'

type Period = 'today' | 'week' | 'lastweek' | '30' | 'all'
const PERIODS: { id: Period; label: string }[] = [
  { id: 'today', label: 'I dag' },
  { id: 'week', label: 'Denne uken' },
  { id: 'lastweek', label: 'Forrige uke' },
  { id: '30', label: 'Siste 30 dager' },
  { id: 'all', label: 'Alle' },
]
type Info = { at?: string; receipt?: string; deviations: string[]; pod: number }

function range(p: Period): [string, string] {
  const now = new Date()
  const add = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }
  if (p === 'today') return [iso(now), iso(now)]
  if (p === 'week') return [iso(monday(now)), iso(add(monday(now), 6))]
  if (p === 'lastweek') return [iso(add(monday(now), -7)), iso(add(monday(now), -1))]
  if (p === '30') return [iso(add(now, -29)), iso(now)]
  return ['0000-01-01', '9999-12-31']
}
const timeFmt = new Intl.DateTimeFormat('nb-NO', { hour: '2-digit', minute: '2-digit' })

// Tabs shared by the planning board and the list of finished jobs
export function PlanTabs({ doneCount }: { doneCount: number }) {
  return (
    <nav className="seg" aria-label="Planlegging">
      <NavLink to="/planlegging" end>Tavle</NavLink>
      <NavLink to="/planlegging/ruter">Ruter</NavLink>
      <NavLink to="/planlegging/utfort">Oppdrag utført <span>{doneCount}</span></NavLink>
    </nav>
  )
}

export default function Done() {
  const { orders, carriers, drivers, refresh } = useData()
  const nav = useNavigate()
  const [period, setPeriod] = useState<Period>('week')
  const [q, setQ] = useState('')
  const [who, setWho] = useState('')
  const [onlyDev, setOnlyDev] = useState(false)
  const [onlyOpen, setOnlyOpen] = useState(false)
  const [info, setInfo] = useState<Record<string, Info>>({})
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [msg, setMsg] = useState<{ t: string; cls: string } | null>(null)
  const [busy, setBusy] = useState(false)

  const done = useMemo(() => orders.filter(isDone), [orders])
  const doneKey = done.map(o => o.id + o.status).join()

  // Delivery time, receipt («Mottatt av …»), deviations along the way and proof of delivery come from the order history.
  const loadInfo = useCallback(async () => {
    const since = new Date(); since.setDate(since.getDate() - 400)
    const [ev, docs] = await Promise.all([
      supabase.from('order_events').select('order_id, type, note, created_at').in('type', ['status:delivered', 'deviation'])
        .gte('created_at', since.toISOString()).order('created_at').limit(10000),
      supabase.from('order_documents').select('order_id, kind').in('kind', ['pod', 'photo'])
        .gte('created_at', since.toISOString()).limit(10000),
    ])
    const m: Record<string, Info> = {}
    const get = (id: string) => (m[id] ??= { deviations: [], pod: 0 })
    for (const e of (ev.data ?? []) as { order_id: string; type: string; note: string; created_at: string }[]) {
      const x = get(e.order_id)
      if (e.type === 'deviation') { if (e.note) x.deviations.push(e.note) } else { x.at = e.created_at; x.receipt = e.note }
    }
    for (const d of (docs.data ?? []) as { order_id: string }[]) get(d.order_id).pod++
    setInfo(m)
  }, [])
  useEffect(() => { loadInfo() }, [loadInfo, doneKey])

  const carrierName = (id: string | null) => carriers.find(c => c.id === id)?.name ?? ''
  const driverName = (id: string | null | undefined) => { const d = drivers.find(x => x.id === id); return d ? d.full_name || d.email : '' }
  const whoName = (o: Order) => driverName(o.driver_id) || carrierName(o.carrier_id) || 'Ingen transportør'
  const dayOf = (o: Order) => {
    const at = info[o.id]?.at
    return at ? iso(new Date(at)) : o.delivery_date || o.promised_date || o.pickup_date || o.created_at.slice(0, 10)
  }
  const late = (o: Order) => !!o.promised_date && dayOf(o) > o.promised_date
  const hadDev = (o: Order) => !!o.deviation || (info[o.id]?.deviations.length ?? 0) > 0

  const [from, to] = range(period)
  const inPeriod = done.filter(o => { const d = dayOf(o); return d >= from && d <= to })
  const ql = q.trim().toLowerCase()
  const list = inPeriod
    .filter(o => !who || (who.startsWith('d:') ? o.driver_id === who.slice(2) : !o.driver_id && o.carrier_id === who.slice(2)))
    .filter(o => !onlyDev || hadDev(o))
    .filter(o => !onlyOpen || o.status === 'delivered')
    .filter(o => !ql || JSON.stringify([o.order_no, o.sender, o.receiver, whoName(o), info[o.id]?.receipt]).toLowerCase().includes(ql))
    .sort((a, b) => (dayOf(b) + (info[b.id]?.at ?? '')).localeCompare(dayOf(a) + (info[a.id]?.at ?? '')))

  const withPromise = list.filter(o => o.promised_date)
  const onTime = withPromise.filter(o => !late(o)).length
  const rev = list.reduce((a, o) => a + (Number(o.price_customer) || 0), 0)
  const cost = list.reduce((a, o) => a + (Number(o.price_carrier) || 0), 0)
  const waiting = list.filter(o => o.status === 'delivered')
  const devCount = list.filter(hadDev).length
  const usedDrivers = drivers.filter(d => inPeriod.some(o => o.driver_id === d.id))
  const usedCarriers = carriers.filter(c => inPeriod.some(o => !o.driver_id && o.carrier_id === c.id))

  const days: [string, Order[]][] = []
  for (const o of list) { const d = dayOf(o); const g = days.find(x => x[0] === d); if (g) g[1].push(o); else days.push([d, [o]]) }

  const selectable = list.filter(o => o.status === 'delivered')
  const chosen = selectable.filter(o => sel.has(o.id))
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  async function markReady() {
    if (!chosen.length) return
    setBusy(true)
    const { error } = await supabase.from('orders').update({ status: 'ready_to_invoice' }).in('id', chosen.map(o => o.id)).eq('status', 'delivered')
    setBusy(false)
    if (error) { setMsg({ t: 'Kunne ikke lagre: ' + errText(error), cls: 'err' }); return }
    setMsg({ t: `${chosen.length} oppdrag er merket klar til fakturering.`, cls: 'good' })
    setSel(new Set())
    await refresh()
  }

  return (
    <div className="sheet">
      <h2>
        <span>Oppdrag utført <small>{period === 'all' ? 'Alle leverte oppdrag' : from === to ? fmtDay(from) : `${fmtDay(from)} – ${fmtDay(to)}`}</small></span>
        <PlanTabs doneCount={done.length} />
      </h2>

      <div className="seg" role="group" aria-label="Periode" style={{ marginBottom: 14 }}>
        {PERIODS.map(p => <button key={p.id} type="button" aria-pressed={period === p.id} onClick={() => { setPeriod(p.id); setSel(new Set()) }}>{p.label}</button>)}
      </div>

      <div className="kpis">
        <div><span>Utført</span><strong>{num(list.length)}</strong><small>{num(list.reduce((a, o) => a + totals(o.order_colli).n, 0))} kolli</small></div>
        <div className={withPromise.length && onTime < withPromise.length ? 'warn-k' : 'ok-k'}>
          <span>Levert i tide</span>
          <strong>{withPromise.length ? Math.round((onTime / withPromise.length) * 100) + ' %' : '–'}</strong>
          <small>{withPromise.length ? `${onTime} av ${withPromise.length} med lovet dato` : 'Ingen med lovet dato'}</small>
        </div>
        <button type="button" className={devCount ? 'warn-k' : ''} aria-pressed={onlyDev} onClick={() => setOnlyDev(v => !v)}>
          <span>Hadde avvik</span><strong>{num(devCount)}</strong><small>{onlyDev ? 'Viser bare disse' : 'Klikk for å vise'}</small>
        </button>
        <button type="button" className={waiting.length ? 'todo-k' : ''} aria-pressed={onlyOpen} onClick={() => setOnlyOpen(v => !v)}>
          <span>Ikke klar til fakturering</span><strong>{num(waiting.length)}</strong><small>{onlyOpen ? 'Viser bare disse' : 'Status Levert'}</small>
        </button>
        <div><span>Omsetning</span><strong>{nok(rev)}</strong><small>Margin {nok(rev - cost)}</small></div>
      </div>

      <div className="tools">
        <input type="search" placeholder="Søk firma, sted, ordrenr., mottatt av" aria-label="Søk i utførte oppdrag" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Sjåfør eller transportør" value={who} onChange={e => setWho(e.target.value)}>
          <option value="">Alle sjåfører og transportører</option>
          {usedDrivers.length > 0 && <optgroup label="Sjåfører">{usedDrivers.map(d => <option key={d.id} value={'d:' + d.id}>{d.full_name || d.email}</option>)}</optgroup>}
          {usedCarriers.length > 0 && <optgroup label="Transportører">{usedCarriers.map(c => <option key={c.id} value={'c:' + c.id}>{c.name}</option>)}</optgroup>}
        </select>
      </div>

      {msg && <p className={'msg ' + msg.cls}>{msg.t}</p>}

      <div className="scroll">
        <table className="stack done-list">
          <thead><tr>
            <th aria-label="Velg">{selectable.length > 0 && <input type="checkbox" aria-label="Velg alle som ikke er klare til fakturering" checked={chosen.length === selectable.length}
              onChange={e => setSel(e.target.checked ? new Set(selectable.map(o => o.id)) : new Set())} />}</th>
            <th>Levert</th><th>Ordre</th><th>Fra → til</th><th>Sjåfør / transportør</th><th className="num">Kolli / kg</th><th>Lovet</th><th>Kvittering</th><th>Status</th>
          </tr></thead>
          {days.map(([d, os]) => (
            <tbody key={d}>
              <tr className="day"><th colSpan={9}>{fmtDay(d)} <small>{os.length} oppdrag</small></th></tr>
              {os.map(o => {
                const t = totals(o.order_colli)
                const i = info[o.id]
                return (
                  <tr key={o.id} onClick={e => { if (!(e.target as HTMLElement).closest('input')) nav(`/ordre/${o.id}`) }}>
                    <td data-l="Velg">{o.status === 'delivered' && <input type="checkbox" aria-label={`Velg ${o.order_no}`} checked={sel.has(o.id)} onChange={() => toggle(o.id)} />}</td>
                    <td data-l="Levert">{i?.at ? timeFmt.format(new Date(i.at)) : '–'}</td>
                    <td data-l="Ordre"><strong>{o.order_no}</strong></td>
                    <td data-l="Fra → til">{o.sender?.city} → {o.receiver?.city}<small>{o.receiver?.company}</small></td>
                    <td data-l="Sjåfør / transportør">{whoName(o)}</td>
                    <td data-l="Kolli / kg" className="num">{num(t.n)} / {num(t.w, 1)}</td>
                    <td data-l="Lovet">{o.promised_date ? <>{fmtDay(o.promised_date)}<small className={late(o) ? 'late' : 'ontime'}>{late(o) ? 'Forsinket' : 'I tide'}</small></> : '–'}</td>
                    <td data-l="Kvittering">
                      {i?.receipt || (i?.at ? 'Levert' : 'Satt som levert på kontoret')}
                      {(i?.pod ?? 0) > 0 && <small>{i!.pod} {i!.pod === 1 ? 'fil' : 'filer'}: signatur / bilde</small>}
                      {hadDev(o) && <small className="dev-flag" title={(i?.deviations ?? []).join('\n')}>Avvik: {(i?.deviations ?? []).at(-1) || o.deviation}</small>}
                    </td>
                    <td data-l="Status"><span className={'pill ' + o.status}>{statusLabel(o.status)}</span></td>
                  </tr>
                )
              })}
            </tbody>
          ))}
        </table>
      </div>
      {!list.length && <div className="empty">{inPeriod.length ? 'Ingen utførte oppdrag passer filteret.' : 'Ingen oppdrag levert i perioden.'}</div>}

      {selectable.length > 0 && (
        <div className="bar done-bar">
          <span className="msg">{chosen.length ? `${chosen.length} valgt` : 'Kryss av leverte oppdrag som er kontrollert, og send dem videre til fakturering.'}</span>
          <button type="button" className="pri" disabled={!chosen.length || busy} onClick={markReady}>{busy ? 'Lagrer…' : 'Merk klar til fakturering'}</button>
        </div>
      )}
    </div>
  )
}
