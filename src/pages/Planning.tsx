import { useState, type DragEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { errText, fmtDay, iso, isoWeek, monday, num, totals } from '../lib/format'
import type { Order } from '../lib/types'
import { PlanTabs, isDone as done } from './Done'

type Kind = 'P' | 'D'

export default function Planning() {
  const { orders, carriers, drivers, refresh } = useData()
  const nav = useNavigate()
  const [week, setWeek] = useState(() => monday(new Date()))
  const [over, setOver] = useState<string | null>(null)
  const [err, setErr] = useState('')

  const today = iso(new Date())
  const days = [...Array(7)].map((_, i) => { const d = new Date(week); d.setDate(d.getDate() + i); return iso(d) })
  // Finished jobs leave the board and are listed under «Oppdrag utført»
  const live = orders.filter(o => o.status !== 'cancelled' && !done(o))
  const unscheduled = live.filter(o => !o.pickup_date)
  const doneCount = orders.filter(done).length
  const carrierName = (id: string | null) => carriers.find(c => c.id === id)?.name ?? 'Ingen transportør'
  const driverName = (id: string | null | undefined) => { const d = drivers.find(x => x.id === id); return d ? d.full_name || d.email : '' }

  async function patch(id: string, d: Partial<Order>) {
    const { error } = await supabase.from('orders').update(d).eq('id', id)
    setErr(error ? 'Kunne ikke lagre: ' + errText(error) : '')
    await refresh()
  }
  const shift = (n: number) => setWeek(w => { const x = new Date(w); x.setDate(x.getDate() + n); return x })

  function onDrop(e: DragEvent, date: string) {
    e.preventDefault(); setOver(null)
    const [id, kind] = e.dataTransfer.getData('text/plain').split('|')
    const o = orders.find(x => x.id === id)
    if (!o) return
    if (kind === 'P' && (o.pickup_date ?? '') !== date) patch(id, { pickup_date: date || null })
    if (kind === 'D' && date && o.delivery_date !== date) patch(id, { delivery_date: date })
  }

  function card(o: Order, kind: Kind) {
    const t = totals(o.order_colli)
    const planned = o.delivery_date || o.promised_date
    const late = o.promised_date && planned && planned > o.promised_date
    return (
      <div key={kind + o.id + (o.promised_date ?? '')} className={`card ${kind}`} draggable
        onDragStart={e => e.dataTransfer.setData('text/plain', `${o.id}|${kind}`)}
        onClick={e => { if (!(e.target as HTMLElement).closest('label, select')) nav(`/ordre/${o.id}`) }}>
        <span className="tag">{kind === 'P' ? 'Henting' : 'Levering'}</span> · <strong>{o.order_no}</strong>
        <div>{o.sender?.city} → {o.receiver?.city}</div>
        <small>{kind === 'P' ? o.sender?.company : o.receiver?.company}</small>
        <small>{driverName(o.driver_id) || carrierName(o.carrier_id)} · {num(t.n)} kolli · {num(t.w, 1)} kg</small>
        {late && <small className="late">Planlagt {fmtDay(planned)}, etter lovet dato</small>}
        {o.deviation && <small className="dev-flag">Avvik: {o.deviation}</small>}
        {drivers.length > 0 && (
          <label>Sjåfør
            <select value={o.driver_id ?? ''} onChange={e => {
              const v = e.target.value || null
              patch(o.id, { driver_id: v, ...(v && o.status === 'booked' ? { status: 'assigned' as const } : {}) })
            }}>
              <option value="">Ingen</option>
              {drivers.map(d => <option key={d.id} value={d.id}>{d.full_name || d.email}</option>)}
            </select>
          </label>
        )}
        <label>Lovet levering
          <input type="date" defaultValue={o.promised_date ?? ''} onChange={e => patch(o.id, { promised_date: e.target.value || null })} />
        </label>
      </div>
    )
  }

  const col = (date: string, title: string, cards: React.ReactNode[], cls = '') => (
    <div key={title} className={`col ${cls}${over === title ? ' over' : ''}`}
      onDragOver={e => { e.preventDefault(); setOver(title) }} onDragLeave={() => setOver(o => (o === title ? null : o))} onDrop={e => onDrop(e, date)}>
      <h3>{title} <small>{cards.length || ''}</small></h3>
      {cards}
    </div>
  )

  return (
    <div className="sheet">
      <h2>
        <span>Planlegging <small>Uke {isoWeek(week)} · {fmtDay(days[0])} – {fmtDay(days[6])}</small></span>
        <PlanTabs doneCount={doneCount} />
        <span className="tools" style={{ margin: 0 }}>
          <button type="button" aria-label="Forrige uke" onClick={() => shift(-7)}>‹</button>
          <button type="button" onClick={() => setWeek(monday(new Date()))}>Denne uken</button>
          <button type="button" aria-label="Neste uke" onClick={() => shift(7)}>›</button>
        </span>
      </h2>
      <p className="note">Blå kort er hentinger, oransje kort er leveringer. Dra et kort til en annen dag for å flytte det, velg sjåfør, eller sett lovet leveringsdato på kortet. Sjåføren får oppdraget i sjåførappen med en gang. Klikk på et kort for å åpne ordren. Leverte oppdrag flyttes til Oppdrag utført.</p>
      {err && <p className="msg err">{err}</p>}
      <div className="scroll">
        <div className="board">
          {col('', 'Ikke planlagt', unscheduled.map(o => card(o, 'P')))}
          {days.map(d => col(d, fmtDay(d), [
            ...live.filter(o => o.pickup_date === d).map(o => card(o, 'P')),
            ...live.filter(o => (o.delivery_date || o.promised_date) === d).map(o => card(o, 'D')),
          ], d === today ? 'today' : ''))}
        </div>
      </div>
    </div>
  )
}
