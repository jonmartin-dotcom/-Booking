import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useData } from '../lib/data'
import { STATUSES, nok, num, statusLabel, totals } from '../lib/format'

export default function Orders() {
  const { orders, carriers, loading } = useData()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [st, setSt] = useState('')
  const carrierName = (id: string | null) => carriers.find(c => c.id === id)?.name ?? ''
  const ql = q.trim().toLowerCase()
  const list = orders.filter(o => (!st || o.status === st) && (!ql || JSON.stringify([o.order_no, o.sender, o.receiver, carrierName(o.carrier_id)]).toLowerCase().includes(ql)))
  const live = list.filter(o => o.status !== 'cancelled')
  const rev = live.reduce((a, o) => a + (Number(o.price_customer) || 0), 0)
  const cost = live.reduce((a, o) => a + (Number(o.price_carrier) || 0), 0)

  return (
    <div className="sheet">
      <h2>Ordrer <small>{list.length ? `${list.length} vist · omsetning ${nok(rev)} · margin ${nok(rev - cost)}` : ''}</small></h2>
      <div className="tools">
        <input type="search" placeholder="Søk firma, sted, referanse, ordrenr." aria-label="Søk i ordrer" value={q} onChange={e => setQ(e.target.value)} />
        <select aria-label="Filtrer på status" value={st} onChange={e => setSt(e.target.value)}>
          <option value="">Alle statuser</option>
          {STATUSES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </div>
      <div className="scroll">
        <table className="stack">
          <thead><tr><th>Ordre</th><th>Fra</th><th>Til</th><th>Transportør</th><th className="num">Kolli / kg</th><th className="num">Kunde</th><th className="num">Margin</th><th>Status</th></tr></thead>
          <tbody>
            {list.map(o => {
              const t = totals(o.order_colli)
              const m = (Number(o.price_customer) || 0) - (Number(o.price_carrier) || 0)
              return (
                <tr key={o.id} onClick={() => nav(`/ordre/${o.id}`)}>
                  <td data-l="Ordre"><strong>{o.order_no}</strong><small>{o.pickup_date || new Date(o.created_at).toLocaleDateString('nb-NO')}</small></td>
                  <td data-l="Fra">{o.sender?.company}<small>{o.sender?.zip} {o.sender?.city}</small></td>
                  <td data-l="Til">{o.receiver?.company}<small>{o.receiver?.zip} {o.receiver?.city}</small></td>
                  <td data-l="Transportør">{carrierName(o.carrier_id)}</td>
                  <td data-l="Kolli / kg" className="num">{num(t.n)} / {num(t.w, 1)}</td>
                  <td data-l="Kunde" className="num">{nok(o.price_customer)}</td>
                  <td data-l="Margin" className="num" style={{ color: m < 0 ? 'var(--bad)' : undefined }}>{nok(m)}</td>
                  <td data-l="Status"><span className={'pill ' + o.status}>{statusLabel(o.status)}</span>{o.deviation && <small className="dev-flag" title={o.deviation}>Avvik</small>}{o.customer_id && <small title="Synlig for kunden i kundeportalen">Kundeportal</small>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!list.length && <div className="empty">{loading ? 'Laster…' : orders.length ? 'Ingen ordrer passer søket.' : 'Ingen ordrer ennå. Book den første under Ny ordre.'}</div>}
    </div>
  )
}
