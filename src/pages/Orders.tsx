import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useData } from '../lib/data'
import { STATUSES, nok, num, statusLabel, totals } from '../lib/format'
import type { Status } from '../lib/types'

const KEY = 'orders-status-filter'
const loadStatuses = (): Status[] => {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter(x => STATUSES.some(s => s.id === x)) : [] } catch { return [] }
}

function StatusFilter({ value, onChange }: { value: Status[]; onChange: (v: Status[]) => void }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current
      if (!d?.open) return
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !d.contains(e.target as Node)) d.open = false
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', close) }
  }, [])
  const toggle = (id: Status) => onChange(value.includes(id) ? value.filter(x => x !== id) : STATUSES.map(s => s.id).filter(x => x === id || value.includes(x)))
  const text = !value.length || value.length === STATUSES.length ? 'Alle statuser' : value.length <= 2 ? value.map(statusLabel).join(', ') : `${value.length} statuser valgt`
  return (
    <details className="multi" ref={ref}>
      <summary aria-label={`Filtrer på status: ${text}`}>{text}</summary>
      <div className="multi-menu" role="group" aria-label="Velg statuser">
        {STATUSES.map(s => (
          <label key={s.id}><input type="checkbox" checked={value.includes(s.id)} onChange={() => toggle(s.id)} /> {s.label}</label>
        ))}
        <button type="button" disabled={!value.length} onClick={() => onChange([])}>Vis alle</button>
      </div>
    </details>
  )
}

export default function Orders() {
  const { orders, carriers, loading } = useData()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [st, setSt] = useState<Status[]>(loadStatuses)
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(st)) } catch { /* ignore */ } }, [st])
  const carrierName = (id: string | null) => carriers.find(c => c.id === id)?.name ?? ''
  const ql = q.trim().toLowerCase()
  const list = orders.filter(o => (!st.length || st.includes(o.status)) && (!ql || JSON.stringify([o.order_no, o.sender, o.receiver, carrierName(o.carrier_id)]).toLowerCase().includes(ql)))
  const live = list.filter(o => o.status !== 'cancelled')
  const rev = live.reduce((a, o) => a + (Number(o.price_customer) || 0), 0)
  const cost = live.reduce((a, o) => a + (Number(o.price_carrier) || 0), 0)

  return (
    <div className="sheet">
      <h2>Ordrer <small>{list.length ? `${list.length} vist · omsetning ${nok(rev)} · margin ${nok(rev - cost)}` : ''}</small></h2>
      <div className="tools">
        <input type="search" placeholder="Søk firma, sted, referanse, ordrenr." aria-label="Søk i ordrer" value={q} onChange={e => setQ(e.target.value)} />
        <StatusFilter value={st} onChange={setSt} />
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
