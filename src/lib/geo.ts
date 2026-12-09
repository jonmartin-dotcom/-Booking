import { supabase } from './supabase'
import type { Party } from './types'

export type LatLng = { lat: number; lng: number }
export type Geo = LatLng & { label: string; approx: boolean }

// Kartverket's open maps (CC BY 4.0), no key needed
export const TILE_URL = 'https://cache.kartverket.no/v1/wmts/1.0.0/topograatone/default/webmercator/{z}/{y}/{x}.png'
export const TILE_ATTRIBUTION = '&copy; <a href="https://www.kartverket.no/" target="_blank" rel="noopener">Kartverket</a>'
const ADDRESS_API = 'https://ws.geonorge.no/adresser/v1/sok'

const norwegian = (p: Pick<Party, 'country'>) => !p.country || /^(no|nor|norge|norway|noreg)$/i.test(p.country.trim())

// One key per address, so the same place is only looked up once
export const addrKey = (p: Pick<Party, 'address' | 'zip' | 'city' | 'country'>) =>
  norwegian(p) && (p.address || p.zip) ? `${p.address} ${p.zip} ${p.city}`.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim() : ''
export const startKey = (s: string) => (s.trim() ? 'start:' + s.toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim() : '')

type Hit = { representasjonspunkt?: { lat: number; lon: number }; adressetekst?: string; poststed?: string; postnummer?: string }

async function search(params: Record<string, string>): Promise<Hit | null> {
  const q = new URLSearchParams({ ...params, treffPerSide: '1', utkoordsys: '4258' })
  try {
    const r = await fetch(`${ADDRESS_API}?${q}`)
    if (!r.ok) return null
    const j = await r.json() as { adresser?: Hit[] }
    return j.adresser?.find(h => h.representasjonspunkt) ?? null
  } catch { return null }
}

// Exact address first, then the street in that postcode, then the postcode alone (marked as approximate)
async function lookup(p: Pick<Party, 'address' | 'zip' | 'city'>): Promise<Geo | null> {
  const street = p.address.trim()
  const zip = p.zip.replace(/\s/g, '')
  const tries: [Record<string, string>, boolean][] = []
  if (street && zip) tries.push([{ sok: street, postnummer: zip }, false])
  if (street) tries.push([{ sok: `${street} ${zip} ${p.city}`.trim() }, false])
  if (zip) tries.push([{ postnummer: zip }, true])
  else if (p.city.trim()) tries.push([{ poststed: p.city.trim() }, true])
  for (const [params, approx] of tries) {
    const h = await search(params)
    if (h?.representasjonspunkt) {
      return { lat: h.representasjonspunkt.lat, lng: h.representasjonspunkt.lon, approx, label: [h.adressetekst, [h.postnummer, h.poststed].filter(Boolean).join(' ')].filter(Boolean).join(', ') }
    }
  }
  return null
}

// A start address is free text: "Industriveien 5, 1337 Sandvika"
export function parseFree(s: string): Pick<Party, 'address' | 'zip' | 'city'> {
  const m = s.match(/^(.*?)[,\s]+(\d{4})\s*(.*)$/)
  return m ? { address: m[1].trim(), zip: m[2], city: m[3].trim() } : { address: s.trim(), zip: '', city: '' }
}

// Look up many addresses: from the shared cache first, then Kartverket for the rest (saved to the cache)
export async function geocodeAll(items: { key: string; p: Pick<Party, 'address' | 'zip' | 'city'> }[]): Promise<Record<string, Geo | null>> {
  const out: Record<string, Geo | null> = {}
  const keys = [...new Set(items.map(i => i.key).filter(Boolean))]
  if (!keys.length) return out
  for (let i = 0; i < keys.length; i += 200) {
    const { data } = await supabase.from('geo_cache').select('key, lat, lng, label, approx').in('key', keys.slice(i, i + 200))
    for (const r of (data ?? []) as (Geo & { key: string })[]) out[r.key] = { lat: r.lat, lng: r.lng, label: r.label, approx: r.approx }
  }
  const missing = keys.filter(k => !(k in out))
  const found: (Geo & { key: string })[] = []
  // A few at a time, to be kind to the free service
  for (let i = 0; i < missing.length; i += 4) {
    await Promise.all(missing.slice(i, i + 4).map(async k => {
      const it = items.find(x => x.key === k)!
      const g = await lookup(it.p)
      out[k] = g
      if (g) found.push({ key: k, ...g })
    }))
  }
  if (found.length) await supabase.from('geo_cache').upsert(found, { onConflict: 'key' })
  return out
}

export function km(a: LatLng, b: LatLng) {
  const R = 6371, r = Math.PI / 180
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

// Rough driving estimate without a routing service: roads are ~35 % longer than a straight line,
// slow in town and faster on longer legs. The route reserve covers the rest (queues, closed roads).
export function driveMin(a: LatLng, b: LatLng) {
  const road = km(a, b) * 1.35
  // First 5 km at town speed, the next 15 km at 45 km/h, the rest at 70 km/h (always longer distance = longer time)
  const town = Math.min(road, 5), mid = Math.min(Math.max(road - 5, 0), 15), far = Math.max(road - 20, 0)
  return (town / 25 + mid / 45 + far / 70) * 60
}
