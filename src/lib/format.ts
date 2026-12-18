import type { Colli, Party, Profile, Status } from './types'

export const STATUSES: { id: Status; label: string }[] = [
  { id: 'booked', label: 'Booket' },
  { id: 'assigned', label: 'Tildelt' },
  { id: 'picked_up', label: 'Hentet' },
  { id: 'delivered', label: 'Levert' },
  { id: 'ready_to_invoice', label: 'Klar til fakturering' },
  { id: 'invoiced', label: 'Fakturert' },
  { id: 'cancelled', label: 'Kansellert' },
]
export const statusLabel = (s: Status) => STATUSES.find(x => x.id === s)?.label ?? s

export const PARTY_FIELDS: { key: keyof Party; label: string; required?: boolean; span: number; type?: string }[] = [
  { key: 'company', label: 'Firmanavn', required: true, span: 6 },
  { key: 'address', label: 'Adresse', required: true, span: 6 },
  { key: 'zip', label: 'Postnummer', required: true, span: 2 },
  { key: 'city', label: 'Sted', required: true, span: 4 },
  { key: 'country', label: 'Land', required: true, span: 3 },
  { key: 'reference', label: 'Referanse', span: 3 },
  { key: 'contact_person', label: 'Kontaktperson', span: 6 },
  { key: 'phone', label: 'Telefon', span: 3, type: 'tel' },
  { key: 'email', label: 'E-post', span: 3, type: 'email' },
]

export const emptyParty = (): Party => ({
  company: '', address: '', zip: '', city: '', country: 'Norge', contact_person: '', phone: '', email: '', reference: '',
})
export const pickParty = (p: Partial<Party> | null | undefined): Party => {
  const e = emptyParty()
  for (const f of PARTY_FIELDS) e[f.key] = String(p?.[f.key] ?? e[f.key] ?? '')
  return e
}

export const nok = (n: number | null | undefined) =>
  new Intl.NumberFormat('nb-NO', { style: 'currency', currency: 'NOK', maximumFractionDigits: 0 }).format(n || 0)
export const num = (n: number, d = 0) => new Intl.NumberFormat('nb-NO', { maximumFractionDigits: d }).format(n || 0)

// Bredden på en trailer/bil i meter. Lastemeter = lengde × bredde / 2,4 (gods stables ikke).
export const LOAD_WIDTH_M = 2.4
const cm = (x: unknown) => (x === '' || x == null ? 0 : Number(x) || 0)
/** Volum i m³ for ett kolli ut fra L × B × H i cm, eller null hvis et mål mangler */
export const dimVolume = (c: Colli) => {
  const l = cm(c.length_cm), b = cm(c.width_cm), h = cm(c.height_cm)
  return l > 0 && b > 0 && h > 0 ? Math.round(l * b * h / 1000) / 1000 : null
}
/** Lastemeter for ett kolli ut fra L × B i cm (0 hvis et mål mangler) */
export const loadMeters = (c: Colli) => {
  const l = cm(c.length_cm), b = cm(c.width_cm)
  return l > 0 && b > 0 ? (l / 100) * (b / 100) / LOAD_WIDTH_M : 0
}
export const dimText = (c: Colli) =>
  cm(c.length_cm) && cm(c.width_cm) && cm(c.height_cm) ? `${num(cm(c.length_cm))}×${num(cm(c.width_cm))}×${num(cm(c.height_cm))} cm` : ''

export const totals = (list: Colli[] = []) =>
  list.reduce((a, c) => {
    const q = Number(c.qty) || 0
    a.n += q; a.v += q * (Number(c.volume_m3) || 0); a.w += q * (Number(c.weight_kg) || 0); a.ldm += q * loadMeters(c)
    return a
  }, { n: 0, v: 0, w: 0, ldm: 0 })

export const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const monday = (d: Date) => {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7))
  return x
}
const dayFmt = new Intl.DateTimeFormat('nb-NO', { weekday: 'short', day: 'numeric', month: 'short' })
export const fmtDay = (s: string | null | undefined) => (s ? dayFmt.format(new Date(s + 'T12:00')) : '')
export const isoWeek = (d: Date) => {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 3 - ((d.getDay() + 6) % 7))
  const y = new Date(t.getFullYear(), 0, 4)
  return 1 + Math.round(((t.getTime() - y.getTime()) / 864e5 - 3 + ((y.getDay() + 6) % 7)) / 7)
}
export const fileSize = (b: number) => (b > 1048576 ? num(b / 1048576, 1) + ' MB' : num(Math.max(1, b / 1024)) + ' KB')
export const mayInvoice = (p: Profile) => p.role === 'admin' || (p.role === 'broker' && !!p.can_invoice)
export const fmtDate = (s: string | null | undefined) => (s ? new Date(s.length === 10 ? s + 'T12:00' : s).toLocaleDateString('nb-NO') : '')
export const errText = (e: unknown) => {
  const msg = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : String(e)
  // PGRST204: the app sends a column the database does not have yet, i.e. a migration has not been run
  const col = /Could not find the '([^']+)' column of '([^']+)'/.exec(msg)
  if (col) return `Databasen mangler feltet «${col[1]}» i tabellen «${col[2]}». En databaseoppdatering i supabase/migrations er ikke kjørt i Supabase ennå (se README).`
  return msg
}

// Kunden som betaler frakten: avsender, mottaker eller en egen fraktbetaler
export const billToId = (o: { bill_to: string; sender_contact_id: string | null; receiver_contact_id: string | null; payer_contact_id?: string | null }) =>
  (o.bill_to === 'receiver' ? o.receiver_contact_id : o.bill_to === 'payer' ? o.payer_contact_id : o.sender_contact_id) ?? ''
