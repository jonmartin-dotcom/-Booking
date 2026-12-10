import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { errText, fmtDay, iso, num, totals } from '../lib/format'
import { TILE_ATTRIBUTION, TILE_URL, addrKey, geocodeAll, parseFree, startKey, type Geo, type LatLng } from '../lib/geo'
import { DEFAULT_SETTINGS, fmtHm, fmtWindow, schedule, stopId, suggest, valid, type Kind, type Planned, type RouteSettings, type Stop } from '../lib/route'
import type { Order } from '../lib/types'
import { PlanTabs, isDone } from './Done'

type SavedStop = { order_id: string; kind: Kind; day: string; driver_id: string | null; seq: number }
type SavedRoute = RouteSettings & { day: string; driver_id: string }

// Driver colours; orange is left out because it means «levering» elsewhere in the app
const COLORS = ['#1b6ea8', '#2e8b57', '#8e44ad', '#c0392b', '#00838f', '#7d6608', '#5d6d7e', '#d81b60', '#3949ab', '#6d4c41']
const NONE = ''
const shiftDay = (d: string, n: number) => { const x = new Date(d + 'T12:00'); x.setDate(x.getDate() + n); return iso(x) }
const oneLine = (o: { address: string; zip: string; city: string }) => [o.address, [o.zip, o.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')
const esc = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

export default function RoutePlan() {
  const { orders, drivers, refresh } = useData()
  const nav = useNavigate()
  const [day, setDay] = useState(() => iso(new Date()))
  const [geo, setGeo] = useState<Record<string, Geo | null>>({})
  const [saved, setSaved] = useState<SavedStop[]>([])
  const [routes, setRoutes] = useState<Record<string, RouteSettings>>({})
  const [local, setLocal] = useState<Record<string, string[]>>({})
  const [focus, setFocus] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ t: string; cls: string } | null>(null)
  const [showUnplanned, setShowUnplanned] = useState(false)
  const asked = useRef(new Set<string>())

  const doneCount = orders.filter(isDone).length
  const lanesKeys = useMemo(() => [...drivers.map(d => d.id), NONE], [drivers])
  const color = useCallback((k: string) => (k === NONE ? '#8a97a8' : COLORS[drivers.findIndex(d => d.id === k) % COLORS.length]), [drivers])
  const laneOf = (o: Order) => (o.driver_id && drivers.some(d => d.id === o.driver_id) ? o.driver_id : NONE)
  const pick = useCallback((id: string) => { setFocus(id); document.getElementById('stop-' + id)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) }, [])
  const name = (k: string) => { const d = drivers.find(x => x.id === k); return d ? d.full_name || d.email : 'Uten sjåfør' }

  // Saved order of stops and route settings for the day
  const loadSaved = useCallback(async () => {
    const [s, r] = await Promise.all([
      supabase.from('route_stops').select('order_id, kind, day, driver_id, seq').eq('day', day),
      supabase.from('routes').select('*').eq('day', day),
    ])
    if (s.error || r.error) { setMsg({ t: 'Kunne ikke hente rutene: ' + errText(s.error || r.error) + '. Er SQL-filen for ruteplanlegging kjørt i Supabase?', cls: 'err' }); return }
    setSaved(s.data as SavedStop[])
    const m: Record<string, RouteSettings> = {}
    for (const x of r.data as SavedRoute[]) m[x.driver_id] = { start_time: x.start_time.slice(0, 5), start_address: x.start_address, buffer_pct: x.buffer_pct, window_hours: Number(x.window_hours), service_min: x.service_min }
    setRoutes(m)
  }, [day])

  useEffect(() => {
    setLocal({}); setFocus(null); loadSaved()
    const ch = supabase.channel('routes-' + day)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'route_stops', filter: `day=eq.${day}` }, () => loadSaved())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'routes', filter: `day=eq.${day}` }, () => loadSaved())
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [day, loadSaved])

  const lastStart = () => { try { return localStorage.getItem('route-start') ?? '' } catch { return '' } }
  const settingsFor = (k: string): RouteSettings => routes[k] ?? { ...DEFAULT_SETTINGS, start_address: lastStart() }

  // Every pickup and delivery that happens this day
  const stops = useMemo(() => {
    const list: Stop[] = []
    for (const o of orders) {
      if (o.status === 'cancelled' || isDone(o)) continue
      if (o.status !== 'picked_up' && o.pickup_date === day) list.push({ id: stopId(o.id, 'pickup'), order: o, kind: 'pickup', party: o.sender })
      if ((o.delivery_date || o.promised_date) === day) list.push({ id: stopId(o.id, 'delivery'), order: o, kind: 'delivery', party: o.receiver })
    }
    return list
  }, [orders, day])
  const unplanned = useMemo(() => orders.filter(o => o.status !== 'cancelled' && !isDone(o) && !o.pickup_date && o.status !== 'picked_up'), [orders])

  // Stops per driver, in the order the planner chose (local edits, then saved order, then pickups before deliveries)
  const lanes = useMemo(() => {
    const by: Record<string, Stop[]> = {}
    for (const k of lanesKeys) by[k] = []
    for (const s of stops) by[s.order.driver_id && by[s.order.driver_id] ? s.order.driver_id : NONE].push(s)
    for (const k of Object.keys(by)) {
      const mine = local[k]
      const rank = (s: Stop) => {
        const i = mine ? mine.indexOf(s.id) : -1
        if (i >= 0) return i
        const r = saved.find(x => x.order_id === s.order.id && x.kind === s.kind && (x.driver_id ?? NONE) === k)
        return r ? 1000 + r.seq : 100000 + (s.kind === 'pickup' ? 0 : 1)
      }
      by[k].sort((a, b) => rank(a) - rank(b))
    }
    return by
  }, [stops, lanesKeys, local, saved])

  // Find coordinates for addresses we have not seen yet
  useEffect(() => {
    const items: { key: string; p: { address: string; zip: string; city: string } }[] = []
    for (const s of stops) { const key = addrKey(s.party); if (key && !asked.current.has(key)) items.push({ key, p: s.party }) }
    for (const k of lanesKeys) {
      const a = settingsFor(k).start_address
      const key = startKey(a)
      if (key && !asked.current.has(key)) items.push({ key, p: parseFree(a) })
    }
    if (!items.length) return
    for (const i of items) asked.current.add(i.key)
    geocodeAll(items).then(g => setGeo(prev => ({ ...prev, ...g })))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stops, lanesKeys, routes])

  const at = useCallback((s: Stop): LatLng | null => geo[addrKey(s.party)] ?? null, [geo])
  const startAt = useCallback((k: string): LatLng | null => geo[startKey(settingsFor(k).start_address)] ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [geo, routes])

  const plans = useMemo(() => {
    const m: Record<string, Planned[]> = {}
    for (const k of lanesKeys) m[k] = k === NONE ? [] : schedule(day, lanes[k] ?? [], at, startAt(k), settingsFor(k))
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lanes, lanesKeys, at, startAt, day, routes])

  // Save the order and the planned times of one driver's route
  async function saveLane(k: string, list: Stop[]) {
    if (k === NONE) return
    const plan = schedule(day, list, at, startAt(k), settingsFor(k))
    const rows = list.map((s, i) => ({
      order_id: s.order.id, kind: s.kind, day, driver_id: k, seq: i,
      eta: plan[i].eta.toISOString(), window_from: plan[i].from.toISOString(), window_to: plan[i].to.toISOString(), updated_at: new Date().toISOString(),
    }))
    if (!rows.length) return
    const { error } = await supabase.from('route_stops').upsert(rows, { onConflict: 'order_id,kind' })
    setMsg(error ? { t: 'Kunne ikke lagre ruten: ' + errText(error), cls: 'err' } : { t: `Ruten til ${name(k)} er lagret. Sjåføren ser rekkefølgen og tidsvinduene i appen.`, cls: 'good' })
  }

  async function saveSettings(k: string, patch: Partial<RouteSettings>) {
    const next = { ...settingsFor(k), ...patch }
    setRoutes(r => ({ ...r, [k]: next }))
    if (patch.start_address !== undefined) try { localStorage.setItem('route-start', patch.start_address) } catch { /* ignore */ }
    const { error } = await supabase.from('routes').upsert({ day, driver_id: k, ...next, updated_at: new Date().toISOString() }, { onConflict: 'day,driver_id' })
    if (error) setMsg({ t: 'Kunne ikke lagre innstillingene: ' + errText(error), cls: 'err' })
  }

  // Times depend on the settings, so re-save the route when they change
  const resave = useRef<string | null>(null)
  useEffect(() => {
    const k = resave.current
    if (k === null) return
    resave.current = null
    saveLane(k, lanes[k] ?? [])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plans])

  async function setDriver(o: Order, k: string) {
    const v = k || null
    const { error } = await supabase.from('orders').update({ driver_id: v, ...(v && o.status === 'booked' ? { status: 'assigned' } : {}) }).eq('id', o.id)
    if (error) { setMsg({ t: 'Kunne ikke bytte sjåfør: ' + errText(error), cls: 'err' }); return false }
    return true
  }

  // Drop a stop on another stop (goes before it) or at the end of a route
  async function onDrop(e: DragEvent, k: string, beforeId: string | null) {
    e.preventDefault(); e.stopPropagation(); setOver(null)
    const id = e.dataTransfer.getData('text/plain')
    const s = stops.find(x => x.id === id)
    if (!s || id === beforeId) return
    const from = laneOf(s.order)
    // Both stops of an order belong to the same driver, so the sibling comes along
    const moving = from === k ? [s] : stops.filter(x => x.order.id === s.order.id)
    const ids = new Set(moving.map(x => x.id))
    const target = (lanes[k] ?? []).filter(x => !ids.has(x.id))
    let i = beforeId ? target.findIndex(x => x.id === beforeId) : target.length
    if (i < 0) i = target.length
    const sib = moving.filter(x => x.id !== s.id)
    const list = [...target.slice(0, i), ...(s.kind === 'delivery' ? [...sib, s] : [s]), ...target.slice(i), ...(s.kind === 'pickup' ? sib : [])]
    const source = from === k ? null : (lanes[from] ?? []).filter(x => !ids.has(x.id))
    setLocal(l => ({ ...l, [k]: list.map(x => x.id), ...(source ? { [from]: source.map(x => x.id) } : {}) }))
    if (!valid(list)) setMsg({ t: `${s.order.order_no}: levering ligger før henting i ruten. Flytt hentingen opp.`, cls: 'err' })
    if (source && !(await setDriver(s.order, k))) return
    await saveLane(k, list)
    if (source) { await saveLane(from, source); await refresh() }
  }

  function suggestLane(k: string) {
    const list = suggest(lanes[k] ?? [], at, startAt(k))
    setLocal(l => ({ ...l, [k]: list.map(x => x.id) }))
    saveLane(k, list)
  }

  async function planToday(o: Order) {
    const { error } = await supabase.from('orders').update({ pickup_date: day }).eq('id', o.id)
    if (error) setMsg({ t: 'Kunne ikke planlegge: ' + errText(error), cls: 'err' })
    await refresh()
  }

  const gmaps = (k: string) => {
    const pts = (lanes[k] ?? []).map(s => oneLine(s.party) || s.party.company).filter(Boolean)
    if (!pts.length) return ''
    const start = settingsFor(k).start_address
    const dest = pts.slice(0, 10)
    const q = new URLSearchParams({ api: '1', destination: dest[dest.length - 1], travelmode: 'driving' })
    if (start) q.set('origin', start)
    if (dest.length > 1) q.set('waypoints', dest.slice(0, -1).join('|'))
    return 'https://www.google.com/maps/dir/?' + q
  }

  const missing = stops.filter(s => addrKey(s.party) && geo[addrKey(s.party)] === null)

  return (
    <div className="sheet">
      <h2>
        <span>Ruter <small>{fmtDay(day)}{day === iso(new Date()) ? ' · i dag' : ''}</small></span>
        <PlanTabs doneCount={doneCount} />
        <span className="tools" style={{ margin: 0 }}>
          <button type="button" aria-label="Forrige dag" onClick={() => setDay(d => shiftDay(d, -1))}>‹</button>
          <input type="date" aria-label="Dag" value={day} onChange={e => e.target.value && setDay(e.target.value)} style={{ width: 'auto', marginTop: 0 }} />
          <button type="button" onClick={() => setDay(iso(new Date()))}>I dag</button>
          <button type="button" aria-label="Neste dag" onClick={() => setDay(d => shiftDay(d, 1))}>›</button>
        </span>
      </h2>
      <p className="note">Dra stoppene i den rekkefølgen sjåføren skal kjøre, eller til en annen sjåfør. «Foreslå rekkefølge» gir korteste vei uten trafikk, og du justerer selv etterpå. Tidene har reserve for kø og hasteoppdrag, og mottaker får et tidsvindu i stedet for et klokkeslett. Linjene på kartet er luftlinje, ikke veien.</p>
      {msg && <p className={'msg ' + msg.cls}>{msg.t}</p>}
      {missing.length > 0 && <p className="msg err">Fant ikke på kartet: {missing.map(s => `${s.order.order_no} (${oneLine(s.party) || 'mangler adresse'})`).join(', ')}. Sjekk adressen på ordren.</p>}

      <div className="routes">
        <RouteMap day={day} lanesKeys={lanesKeys} lanes={lanes} plans={plans} at={at} startAt={startAt} color={color} focus={focus}
          onPick={pick} />

        <div className="lanes">
          {lanesKeys.map(k => {
            const list = lanes[k] ?? []
            if (k === NONE && !list.length) return null
            const plan = plans[k] ?? []
            const st = settingsFor(k)
            const ord = [...new Map(list.map(s => [s.order.id, s.order])).values()]
            const t = totals(ord.flatMap(o => o.order_colli ?? []))
            const kmSum = plan.reduce((a, p) => a + p.km, 0)
            const last = plan[plan.length - 1]
            const end = last ? new Date(last.eta.getTime() + st.service_min * 60000) : null
            const link = k !== NONE ? gmaps(k) : ''
            return (
              <section key={k || 'none'} className={'lane' + (over === k ? ' over' : '')} style={{ '--c': color(k) } as React.CSSProperties}
                onDragOver={e => { e.preventDefault(); setOver(k) }} onDragLeave={() => setOver(o => (o === k ? null : o))} onDrop={e => onDrop(e, k, null)}>
                <div className="lane-head">
                  <h3><i />{name(k)} <small>{list.length ? `${list.length} stopp` : 'Ingen stopp'}{kmSum ? ` · ca. ${num(kmSum)} km` : ''}{end ? ` · ferdig ca. ${fmtHm(end)}` : ''}{t.w ? ` · ${num(t.w)} kg · ${num(t.v, 1)} m³` : ''}</small></h3>
                  {k !== NONE && (
                    <div className="lane-set">
                      <label>Start <input type="time" value={st.start_time} onChange={e => { resave.current = k; saveSettings(k, { start_time: e.target.value || '08:00' }) }} /></label>
                      <label className="wide">Starter fra <input defaultValue={st.start_address} key={day + k + st.start_address} placeholder="Adresse, postnr. sted" onBlur={e => { if (e.target.value !== st.start_address) { resave.current = k; saveSettings(k, { start_address: e.target.value.trim() }) } }} /></label>
                      <label>Reserve
                        <select value={st.buffer_pct} onChange={e => { resave.current = k; saveSettings(k, { buffer_pct: Number(e.target.value) }) }}>
                          {[0, 10, 20, 30, 40, 50].map(v => <option key={v} value={v}>{v} %</option>)}
                        </select>
                      </label>
                      <label>Tidsvindu
                        <select value={st.window_hours} onChange={e => { resave.current = k; saveSettings(k, { window_hours: Number(e.target.value) }) }}>
                          {[1, 2, 3, 4].map(v => <option key={v} value={v}>{v} t</option>)}
                        </select>
                      </label>
                      <label>Per stopp
                        <select value={st.service_min} onChange={e => { resave.current = k; saveSettings(k, { service_min: Number(e.target.value) }) }}>
                          {[5, 10, 15, 20, 30, 45, 60].map(v => <option key={v} value={v}>{v} min</option>)}
                        </select>
                      </label>
                    </div>
                  )}
                  {k !== NONE && list.length > 1 && (
                    <div className="lane-act">
                      <button type="button" onClick={() => suggestLane(k)}>Foreslå rekkefølge</button>
                      {link && <a className="link" href={link} target="_blank" rel="noopener">Se ruten med trafikk i Google Maps</a>}
                    </div>
                  )}
                </div>
                <ol>
                  {list.map((s, i) => {
                    const p = plan[i]
                    const g = geo[addrKey(s.party)]
                    const late = s.kind === 'delivery' && s.order.promised_date && s.order.promised_date < day
                    return (
                      <li key={s.id} id={'stop-' + s.id} className={'stop ' + (s.kind === 'pickup' ? 'P' : 'D') + (focus === s.id ? ' focus' : '')} draggable
                        onDragStart={e => e.dataTransfer.setData('text/plain', s.id)}
                        onDragOver={e => { e.preventDefault(); e.stopPropagation(); setOver(k) }}
                        onDrop={e => onDrop(e, k, s.id)}
                        onClick={() => setFocus(s.id)} onDoubleClick={() => nav(`/ordre/${s.order.id}`)}>
                        <b className="n">{k === NONE ? '–' : i + 1}</b>
                        <div>
                          <span className="tag">{s.kind === 'pickup' ? 'Henting' : 'Levering'}</span> · <strong>{s.order.order_no}</strong> · {s.party.company}
                          <small>{oneLine(s.party) || 'Mangler adresse'}{g?.approx ? ' (omtrentlig plassering)' : ''}</small>
                          {p && <small className="eta">Ca. {fmtHm(p.eta)} · tidsvindu {fmtWindow(p.from, p.to)}</small>}
                          {late && <small className="late">Lovet {fmtDay(s.order.promised_date)}</small>}
                          {s.order.deviation && <small className="dev-flag">Avvik: {s.order.deviation}</small>}
                        </div>
                      </li>
                    )
                  })}
                </ol>
              </section>
            )
          })}
          {!stops.length && <div className="empty">Ingen hentinger eller leveringer {fmtDay(day)}.</div>}

          {unplanned.length > 0 && (
            <section className="lane unplanned">
              <div className="lane-head"><h3><button type="button" className="ghost" onClick={() => setShowUnplanned(v => !v)} aria-expanded={showUnplanned}>{showUnplanned ? '▾' : '▸'} Ikke planlagt <small>{unplanned.length}</small></button></h3></div>
              {showUnplanned && (
                <ol>
                  {unplanned.map(o => (
                    <li key={o.id} className="stop P">
                      <div>
                        <strong>{o.order_no}</strong> · {o.sender?.city} → {o.receiver?.city}
                        <small>{o.sender?.company}</small>
                      </div>
                      <button type="button" onClick={() => planToday(o)}>Hent {fmtDay(day)}</button>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  )
}

type MapProps = {
  day: string; lanesKeys: string[]; lanes: Record<string, Stop[]>; plans: Record<string, Planned[]>
  at: (s: Stop) => LatLng | null; startAt: (k: string) => LatLng | null; color: (k: string) => string
  focus: string | null; onPick: (id: string) => void
}

function RouteMap({ day, lanesKeys, lanes, plans, at, startAt, color, focus, onPick }: MapProps) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const layer = useRef<L.LayerGroup | null>(null)
  const markers = useRef<Record<string, L.Marker>>({})
  const fitted = useRef('')

  useEffect(() => {
    if (!el.current || map.current) return
    const m = L.map(el.current, { zoomControl: true }).setView([59.91, 10.75], 10)
    L.tileLayer(TILE_URL, { attribution: TILE_ATTRIBUTION, maxZoom: 18 }).addTo(m)
    layer.current = L.layerGroup().addTo(m)
    map.current = m
    return () => { m.remove(); map.current = null }
  }, [])

  useEffect(() => {
    const m = map.current, g = layer.current
    if (!m || !g) return
    g.clearLayers(); markers.current = {}
    const all: L.LatLngExpression[] = []
    for (const k of lanesKeys) {
      const list = lanes[k] ?? []
      const c = color(k)
      const line: L.LatLngExpression[] = []
      const s0 = startAt(k)
      if (s0 && list.length && k) {
        line.push([s0.lat, s0.lng])
        L.marker([s0.lat, s0.lng], { icon: L.divIcon({ className: '', html: `<span class="pin start" style="--c:${c}">S</span>`, iconSize: [26, 26], iconAnchor: [13, 13] }) }).addTo(g)
      }
      list.forEach((s, i) => {
        const p = at(s)
        if (!p) return
        line.push([p.lat, p.lng]); all.push([p.lat, p.lng])
        const plan = plans[k]?.[i]
        const html = `<span class="pin ${s.kind === 'pickup' ? 'P' : 'D'}" style="--c:${c}">${k ? i + 1 : ''}</span>`
        const mk = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: '', html, iconSize: [28, 28], iconAnchor: [14, 14] }), title: `${s.order.order_no} ${s.party.company}` })
          .bindPopup(`<strong>${esc(s.kind === 'pickup' ? 'Henting' : 'Levering')} · ${esc(s.order.order_no)}</strong><br>${esc(s.party.company)}<br>${esc(oneLine(s.party))}${plan ? `<br>Ca. ${fmtHm(plan.eta)} · vindu ${fmtWindow(plan.from, plan.to)}` : ''}`)
          .on('click', () => onPick(s.id))
          .addTo(g)
        markers.current[s.id] = mk
      })
      if (k && line.length > 1) L.polyline(line, { color: c, weight: 3, opacity: 0.75, dashArray: '6 6' }).addTo(g)
    }
    const key = day + ':' + all.length
    if (all.length && fitted.current !== key) { m.fitBounds(L.latLngBounds(all), { padding: [30, 30], maxZoom: 13 }); fitted.current = key }
  }, [day, lanesKeys, lanes, plans, at, startAt, color, onPick])

  useEffect(() => {
    const mk = focus ? markers.current[focus] : null
    if (mk) mk.openPopup()
  }, [focus])

  return <div className="route-map" ref={el} />
}
