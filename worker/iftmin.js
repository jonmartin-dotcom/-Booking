// Leser EDIFACT IFTMIN (transportoppdrag) slik Cargonizer/Logistra og andre fraktsystemer sender det,
// og gjør hver melding om til en ordre i bookingsystemets format (avsender, mottaker, kolli).
//
// Støtter flere meldinger (UNH … UNT) i én fil, egendefinerte skilletegn (UNA) og ? som escape-tegn.

const PACKAGE = { ZCL: 'Kolli', PK: 'Kolli', CT: 'Kartong', PE: 'Pall', PX: 'Pall', EP: 'Europall', HP: 'Halvpall', QP: 'Kvartpall', PL: 'Pall' }
const COUNTRY = { NO: 'Norway', SE: 'Sweden', DK: 'Denmark', FI: 'Finland', DE: 'Germany' }

// Del opp en EDIFACT-fil i segmenter, hvert segment en liste av elementer, hvert element en liste av komponenter
export function segments(text) {
  let s = String(text || '').replace(/^\uFEFF/, '')
  let comp = ':', elem = '+', dec = '.', rel = '?', term = "'"
  const una = s.indexOf('UNA')
  if (una >= 0 && una < 5) {
    const d = s.slice(una + 3, una + 9)
    comp = d[0]; elem = d[1]; dec = d[2]; rel = d[3]; term = d[5]
    s = s.slice(una + 9)
  }
  const out = []
  let seg = [], el = [], cur = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === rel && i + 1 < s.length) { cur += s[++i]; continue }
    if (c === comp) { el.push(cur); cur = ''; continue }
    if (c === elem) { el.push(cur); seg.push(el); el = []; cur = ''; continue }
    if (c === term) {
      el.push(cur); seg.push(el)
      const tag = (seg[0][0] || '').replace(/[\s\r\n]+/g, '')
      if (tag) out.push({ tag, e: seg.slice(1) })
      seg = []; el = []; cur = ''
      continue
    }
    if ((c === '\n' || c === '\r') && !seg.length && !el.length && !cur) continue
    cur += c
  }
  return { list: out, dec }
}

const v = (seg, i, j = 0) => (seg?.e[i]?.[j] ?? '').trim()
const num = (s, dec = '.') => {
  const n = parseFloat(String(s || '').replace(dec, '.'))
  return Number.isFinite(n) ? n : 0
}
const ediDate = (s, fmt) => {
  const d = String(s || '')
  if ((fmt === '102' || !fmt) && /^\d{8}/.test(d)) return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
  if (fmt === '203' && /^\d{12}/.test(d)) return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
  return null
}

function party(nad) {
  // NAD+qual+id::agency+name1:name2+name+street1:street2+city+region+zip+country
  const name = [v(nad, 2), v(nad, 2, 1), v(nad, 3), v(nad, 3, 1)].filter(Boolean).join(' ').trim()
  const street = [v(nad, 4), v(nad, 4, 1), v(nad, 4, 2)].filter(Boolean).join(', ')
  const cc = v(nad, 8).toUpperCase()
  return {
    company: name, address: street, zip: v(nad, 7), city: v(nad, 5),
    country: COUNTRY[cc] || cc || 'Norway', contact_person: '', phone: '', email: '', reference: '',
    party_id: v(nad, 1),
  }
}

// Gjør én melding (segmentene mellom UNH og UNT) om til en ordre
function message(segs, dec) {
  const o = { doc_no: '', doc_date: null, pickup_date: null, delivery_date: null, service: '', notes: [], refs: [],
    parties: {}, colli: [], total_weight: 0, total_volume: 0 }
  let lastParty = null, lastColli = null
  for (const seg of segs) {
    switch (seg.tag) {
      case 'BGM': o.doc_no = v(seg, 1); break
      case 'DTM': {
        const q = v(seg, 0), d = ediDate(v(seg, 0, 1), v(seg, 0, 2))
        if (q === '137') o.doc_date = d
        else if (['10', '200', '234'].includes(q)) o.pickup_date = o.pickup_date || d
        else if (['2', '17', '64', '69'].includes(q)) o.delivery_date = o.delivery_date || d
        break
      }
      case 'TSR': o.service = v(seg, 0); break
      case 'FTX': {
        const t = [0, 1, 2, 3, 4].map(j => v(seg, 3, j)).filter(Boolean).join(' ')
        if (t) o.notes.push(t)
        break
      }
      case 'RFF': if (v(seg, 0, 1)) o.refs.push({ type: v(seg, 0), value: v(seg, 0, 1) }); break
      case 'CNT':
        if (v(seg, 0) === '7') o.total_weight = num(v(seg, 0, 1), dec)
        if (v(seg, 0) === '15') o.total_volume = num(v(seg, 0, 1), dec)
        break
      case 'NAD': {
        const p = party(seg)
        o.parties[v(seg, 0)] = p
        lastParty = p; lastColli = null
        break
      }
      case 'CTA': if (lastParty && !lastColli) lastParty.contact_person = v(seg, 1, 1) || v(seg, 1); break
      case 'COM': {
        if (!lastParty || lastColli) break
        const kind = v(seg, 0, 1), val = v(seg, 0)
        if (kind === 'EM' && !lastParty.email) lastParty.email = val
        if ((kind === 'TE' || kind === 'AL') && !lastParty.phone) lastParty.phone = val
        break
      }
      case 'GID': {
        lastParty = null
        const qty = Math.max(1, Math.round(num(v(seg, 1), dec)) || 1)
        const desc = [v(seg, 1, 4), v(seg, 1, 3)].filter(Boolean).join(' ') || PACKAGE[v(seg, 1, 1).toUpperCase()] || v(seg, 1, 1)
        lastColli = { qty, description: desc, weight_kg: 0, volume_m3: 0, length_cm: null, width_cm: null, height_cm: null, packages: [] }
        o.colli.push(lastColli)
        break
      }
      case 'MEA': {
        if (!lastColli) break
        const what = v(seg, 0), unit = v(seg, 2).toUpperCase(), val = num(v(seg, 2, 1), dec)
        if (what === 'WT' || what === 'AAE' && v(seg, 1) === 'G') {
          if (unit === 'KGM' || !unit) lastColli.weight_kg = val
        } else if (what === 'VOL' || what === 'AAE' && v(seg, 1) === 'AAW') {
          lastColli.volume_m3 = unit === 'DMQ' ? val / 1000 : unit === 'CMQ' ? val / 1e6 : val
        }
        break
      }
      case 'DIM': {
        if (!lastColli) break
        const unit = v(seg, 1).toUpperCase()
        const f = unit === 'MTR' ? 100 : unit === 'MMT' ? 0.1 : 1
        const [l, w, h] = [1, 2, 3].map(j => num(v(seg, 1, j), dec) * f)
        if (l) lastColli.length_cm = Math.round(l * 10) / 10
        if (w) lastColli.width_cm = Math.round(w * 10) / 10
        if (h) lastColli.height_cm = Math.round(h * 10) / 10
        break
      }
      case 'PCI': case 'GIN': {
        if (!lastColli) break
        const id = v(seg, 1)
        if (id) lastColli.packages.push(id)
        break
      }
    }
  }
  // Volum fra mål når meldingen ikke har volum
  for (const c of o.colli) {
    if (!c.volume_m3 && c.length_cm && c.width_cm && c.height_cm) {
      c.volume_m3 = Math.round(c.length_cm * c.width_cm * c.height_cm / 1e6 * c.qty * 1000) / 1000
    }
    c.weight_kg = Math.round(c.weight_kg * 10) / 10
  }
  if (!o.colli.length && (o.total_weight || o.total_volume)) {
    o.colli.push({ qty: 1, description: '', weight_kg: o.total_weight, volume_m3: o.total_volume, length_cm: null, width_cm: null, height_cm: null, packages: [] })
  }
  const P = o.parties
  // CZ = avsender, CN = mottaker. PW (hentested) og DP (leveringssted) overstyrer når de finnes.
  o.sender = P.PW?.company ? { ...P.PW, contact_person: P.PW.contact_person || P.CZ?.contact_person || '', phone: P.PW.phone || P.CZ?.phone || '', email: P.PW.email || P.CZ?.email || '' } : P.CZ || null
  o.receiver = P.DP?.company ? { ...P.DP, contact_person: P.DP.contact_person || P.CN?.contact_person || '', phone: P.DP.phone || P.CN?.phone || '', email: P.DP.email || P.CN?.email || '' } : P.CN || null
  o.consignor = P.CZ || null
  o.payer = P.FP || null
  return o
}

// Les en hel fil. Gir avsender-ID fra UNB (brukes til å finne kunden) og én ordre per melding.
export function parseIftmin(text) {
  const { list, dec } = segments(text)
  const unb = list.find(s => s.tag === 'UNB')
  const res = {
    sender_id: v(unb, 1), recipient_id: v(unb, 2), interchange_ref: v(unb, 4),
    application: v(unb, 6), messages: [], errors: [],
  }
  let cur = null
  for (const seg of list) {
    if (seg.tag === 'UNH') { cur = { type: v(seg, 1), ref: v(seg, 0), segs: [] }; continue }
    if (seg.tag === 'UNT') {
      if (cur) {
        if (cur.type && cur.type !== 'IFTMIN') res.errors.push(`Melding ${cur.ref} er ${cur.type}, ikke IFTMIN`)
        else res.messages.push({ ref: cur.ref, ...message(cur.segs, dec) })
      }
      cur = null
      continue
    }
    if (cur) cur.segs.push(seg)
  }
  if (!unb) res.errors.push('Fant ikke UNB (ikke en EDIFACT-fil?)')
  if (unb && !res.messages.length && !res.errors.length) res.errors.push('Fila har ingen IFTMIN-meldinger')
  return res
}

// Gjør en lest melding om til det databasen tar imot
export function toOrder(m) {
  const clean = p => p && {
    company: p.company || '', address: p.address || '', zip: p.zip || '', city: p.city || '', country: p.country || 'Norway',
    contact_person: p.contact_person || '', phone: p.phone || '', email: p.email || '', reference: p.reference || '',
  }
  const service = { 19: 'Ekspress', 20: 'Distribusjon', 21: 'Møbellevering' }[m.service] || (m.service ? `Tjeneste ${m.service}` : '')
  const refs = m.refs.filter(r => r.value && r.value !== m.doc_no).map(r => r.value)
  const lines = [
    `Fra EDI · sendingsnr. ${m.doc_no}${service ? ` · ${service}` : ''}`,
    refs.length ? `Referanse: ${refs.join(', ')}` : '',
    ...m.notes,
  ].filter(Boolean)
  const sender = clean(m.sender), receiver = clean(m.receiver)
  if (sender && refs[0]) sender.reference = refs[0]
  return {
    external_ref: m.doc_no,
    order: {
      sender, receiver,
      pickup_date: m.pickup_date || m.doc_date || null,
      delivery_date: m.delivery_date || null,
      notes: lines.join('\n'),
    },
    colli: m.colli.map(c => ({
      qty: c.qty, description: [c.description, c.packages.length ? `(${c.packages.join(', ')})` : ''].filter(Boolean).join(' ').slice(0, 200),
      weight_kg: c.weight_kg, volume_m3: c.volume_m3, length_cm: c.length_cm, width_cm: c.width_cm, height_cm: c.height_cm,
    })),
  }
}
