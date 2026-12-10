import { driveMin, km, type LatLng } from './geo'
import type { Order, Party } from './types'

export type Kind = 'pickup' | 'delivery'
export type Stop = { id: string; order: Order; kind: Kind; party: Party }
export type RouteSettings = { start_time: string; start_address: string; buffer_pct: number; window_hours: number; service_min: number }
export type Planned = { id: string; eta: Date; from: Date; to: Date; driveMin: number; km: number }

export const DEFAULT_SETTINGS: RouteSettings = { start_time: '08:00', start_address: '', buffer_pct: 20, window_hours: 2, service_min: 10 }
export const stopId = (orderId: string, kind: Kind) => `${orderId}|${kind}`

const HALF_HOUR = 30 * 60000
const floorHalf = (d: Date) => new Date(Math.floor(d.getTime() / HALF_HOUR) * HALF_HOUR)

// Arrival per stop: driving + time at each stop, stretched by the reserve so there is room for
// queues, closed roads and urgent jobs. The receiver gets a window, not an exact time.
export function schedule(day: string, stops: Stop[], at: (s: Stop) => LatLng | null, start: LatLng | null, s: RouteSettings): Planned[] {
  const [h, m] = (s.start_time || '08:00').split(':').map(Number)
  const t0 = new Date(`${day}T00:00`).getTime() + ((h || 0) * 60 + (m || 0)) * 60000
  let t = t0
  let prev = start
  const stretch = 1 + (s.buffer_pct || 0) / 100
  const out: Planned[] = []
  for (const st of stops) {
    const p = at(st)
    const d = prev && p ? driveMin(prev, p) : 0
    t += d * stretch * 60000
    const eta = new Date(t)
    const from = floorHalf(new Date(Math.max(t - 15 * 60000, t0)))
    const to = new Date(from.getTime() + (s.window_hours || 2) * 3600000)
    out.push({ id: st.id, eta, from, to, driveMin: d, km: prev && p ? km(prev, p) * 1.35 : 0 })
    t += (s.service_min || 0) * stretch * 60000
    if (p) prev = p
  }
  return out
}

// A pickup must come before the delivery of the same order when both are on the route
export function valid(stops: Stop[]) {
  const seen = new Set<string>()
  for (const s of stops) {
    if (s.kind === 'pickup') seen.add(s.order.id)
    else if (stops.some(x => x.order.id === s.order.id && x.kind === 'pickup') && !seen.has(s.order.id)) return false
  }
  return true
}

const cost = (list: Stop[], at: (s: Stop) => LatLng | null, start: LatLng | null) => {
  let c = 0, prev = start
  for (const s of list) { const p = at(s); if (prev && p) c += driveMin(prev, p); if (p) prev = p }
  return c
}

// Suggested order without traffic: nearest next stop, then swap segments while it gets shorter.
// It is only a suggestion; the planner decides and can drag stops afterwards.
export function suggest(stops: Stop[], at: (s: Stop) => LatLng | null, start: LatLng | null): Stop[] {
  const known = stops.filter(s => at(s))
  const unknown = stops.filter(s => !at(s))
  const left = [...known]
  const out: Stop[] = []
  let prev = start ?? (left[0] ? at(left[0]) : null)
  while (left.length) {
    const ok = left.filter(s => s.kind === 'pickup' || !left.some(x => x.order.id === s.order.id && x.kind === 'pickup'))
    let best = ok[0], bd = Infinity
    for (const s of ok) { const d = prev ? driveMin(prev, at(s)!) : 0; if (d < bd) { bd = d; best = s } }
    out.push(best); left.splice(left.indexOf(best), 1); prev = at(best)
  }
  let cur = out, cc = cost(cur, at, start), better = true, rounds = 0
  while (better && rounds++ < 50) {
    better = false
    for (let i = 0; i < cur.length - 1; i++) {
      for (let j = i + 1; j < cur.length; j++) {
        const next = [...cur.slice(0, i), ...cur.slice(i, j + 1).reverse(), ...cur.slice(j + 1)]
        if (!valid(next)) continue
        const nc = cost(next, at, start)
        if (nc < cc - 0.01) { cur = next; cc = nc; better = true }
      }
    }
  }
  return [...cur, ...unknown]
}

const hm = new Intl.DateTimeFormat('nb-NO', { hour: '2-digit', minute: '2-digit' })
export const fmtHm = (d: Date | string | null | undefined) => (d ? hm.format(typeof d === 'string' ? new Date(d) : d) : '')
export const fmtWindow = (from: Date | string | null | undefined, to: Date | string | null | undefined) => (from && to ? `${fmtHm(from)}–${fmtHm(to)}` : '')
