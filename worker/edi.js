// EDI-mottak (IFTMIN). Kunder som Gulvhandelen og Sportienda booker i Cargonizer eller et annet fraktsystem,
// og oppdragene kommer inn her og blir ordrer med status Booket.
//
// To måter å ta imot på:
//   1. HTTP:   POST https://<nettsiden>/api/edi med EDI-fila som body.
//              Nøkkel: «Authorization: Bearer <EDI_TOKEN>» eller ?token=<EDI_TOKEN> i adressen.
//   2. E-post: Cloudflare Email Routing sender e-post til en adresse (f.eks. edi@springlogistikk.no) videre til
//              denne workeren. EDI-fila kan ligge som vedlegg eller i selve e-posten.
//
// Innstillinger i Cloudflare (Workers & Pages → booking → Settings → Variables and secrets):
//   SUPABASE_SERVICE_ROLE_KEY  Secret key (service role) fra Supabase → Project Settings → API Keys. Type: Secret.
//   EDI_TOKEN                  Lang tilfeldig nøkkel som HTTP-avsendere må sende med. Type: Secret.
//   EDI_ALLOWED_FROM           Valgfritt: e-postadresser/domener som får sende EDI på e-post, skilt med komma
//                              (f.eks. «logistra.no, gulvhandelen.no»). Tom = alle, men avsender-ID må uansett være registrert.
//
// Hvem som får sende styres i bookingsystemet under EDI (avsender-ID fra UNB → kunde i kontaktboken).
import PostalMime from 'postal-mime'
import { parseIftmin, toOrder } from './iftmin.js'

const DEFAULT_SUPABASE_URL = 'https://bwgvagldfnfsritmmbzh.supabase.co'
const MAX_BYTES = 2_000_000

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

function rpc(env) {
  const url = (env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '').replace(/\/(rest|auth|storage)\/v1$/, '')
  const key = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  return async (fn, args) => {
    const headers = { apikey: key, 'content-type': 'application/json' }
    // Gamle service_role-nøkler er JWT og må også stå i Authorization. Nye sb_secret_-nøkler skal bare i apikey.
    if (key.startsWith('eyJ')) headers.authorization = `Bearer ${key}`
    const r = await fetch(`${url}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args) })
    const text = await r.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = text }
    if (!r.ok) throw new Error(`Supabase ${fn}: ${r.status} ${typeof data === 'object' && data?.message ? data.message : text}`.slice(0, 500))
    return data
  }
}

// Les én EDI-fil og lag ordrer. Gir en oppsummering per melding tilbake.
export async function importEdi(raw, channel, env) {
  const call = rpc(env)
  const parsed = parseIftmin(raw)
  const results = []
  if (parsed.errors.length && !parsed.messages.length) {
    await call('edi_log_failure', { p_channel: channel, p_sender: parsed.sender_id, p_error: parsed.errors.join('; '), p_raw: raw })
    return { sender_id: parsed.sender_id, results: [{ status: 'failed', error: parsed.errors.join('; ') }] }
  }
  for (const m of parsed.messages) {
    const o = toOrder(m)
    const res = await call('edi_import_order', {
      p_channel: channel, p_sender: parsed.sender_id, p_external_ref: o.external_ref,
      p_order: o.order, p_colli: o.colli, p_raw: raw,
    })
    results.push({ external_ref: o.external_ref, ...res })
  }
  return { sender_id: parsed.sender_id, results }
}

function sameSecret(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b))
  if (!x.length || x.length !== y.length) return false
  let d = 0
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i]
  return d === 0
}

export async function ediHttp(request, env) {
  const token = (env.EDI_TOKEN || '').trim()
  const missing = [!token && 'EDI_TOKEN', !(env.SUPABASE_SERVICE_ROLE_KEY || '').trim() && 'SUPABASE_SERVICE_ROLE_KEY'].filter(Boolean)
  if (missing.length) return json({ error: `EDI er ikke satt opp. Mangler i Cloudflare: ${missing.join(', ')}` }, 503)
  const url = new URL(request.url)
  const given = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '') || url.searchParams.get('token') || ''
  if (!sameSecret(given.trim(), token)) return json({ error: 'Feil eller manglende nøkkel' }, 401)
  const len = Number(request.headers.get('content-length') || 0)
  if (len > MAX_BYTES) return json({ error: 'Fila er for stor' }, 413)
  const raw = await request.text()
  if (!raw.trim()) return json({ error: 'Tom fil' }, 400)
  try {
    const out = await importEdi(raw, 'http', env)
    const failed = out.results.some(r => r.status === 'failed')
    return json(out, failed ? 422 : 200)
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500)
  }
}

const looksLikeEdi = s => /^\s*(\uFEFF)?(UNA|UNB)/.test(s) && s.includes('UNH')

function allowed(from, env) {
  const list = String(env.EDI_ALLOWED_FROM || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
  if (!list.length) return true
  const f = String(from || '').toLowerCase()
  return list.some(a => (a.includes('@') ? f === a : f.endsWith('@' + a) || f.endsWith('.' + a)))
}

// Cloudflare Email Routing → workeren
export async function ediEmail(message, env) {
  if (!allowed(message.from, env)) { message.setReject('Avsenderen har ikke lov til å sende EDI hit'); return }
  if (message.rawSize > MAX_BYTES * 5) { message.setReject('E-posten er for stor'); return }
  const mail = await PostalMime.parse(message.raw)
  const files = []
  for (const a of mail.attachments || []) {
    const text = typeof a.content === 'string' ? a.content : new TextDecoder('utf-8').decode(a.content)
    if (looksLikeEdi(text)) files.push(text)
  }
  if (!files.length && mail.text && looksLikeEdi(mail.text.trim())) files.push(mail.text.trim())
  if (!files.length) {
    await rpc(env)('edi_log_failure', { p_channel: 'email', p_sender: '', p_error: `Fant ingen EDI-fil i e-post fra ${message.from} (emne: ${mail.subject || ''})`, p_raw: (mail.text || '').slice(0, 20000) })
    return
  }
  for (const f of files) await importEdi(f, 'email', env)
}
