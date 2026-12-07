// Fakturering mot PowerOffice Go API v2 (https://developer.poweroffice.net).
//
// Nøklene ligger som "secrets" i Cloudflare (Workers & Pages → booking → Settings → Variables and secrets):
//   POWEROFFICE_APPLICATION_KEY   Application key (fra PowerOffice når integrasjonen er godkjent)
//   POWEROFFICE_CLIENT_KEY        Client key (vises én gang når integrasjonen legges til i Go)
//   POWEROFFICE_SUBSCRIPTION_KEY  Subscription key (Developer Portal → Profile)
//   POWEROFFICE_PRODUCT_CODE      Varenummeret for frakt i Go. Varen bestemmer salgskonto og MVA.
//   POWEROFFICE_DEPARTMENT_CODE   Avdelingen fakturaen føres på (standard: 3 = Transport). Tom verdi = ingen avdeling.
//   POWEROFFICE_ENV               "demo" eller "production" (standard: demo)
//   POWEROFFICE_SEND              "auto" (standard): fakturaen sendes til kunden med en gang (EHF, eFaktura eller e-post).
//                                 Krever at PowerOffice har gitt integrasjonen tilgang til utsending.
//                                 "draft": fakturaen legges bare som ordre i Go og sendes derfra.
//
// Brukerens Supabase-innlogging sendes med, og databasen sjekker faktureringstilgangen.

const DEFAULT_SUPABASE_URL = 'https://bwgvagldfnfsritmmbzh.supabase.co'
const DEFAULT_SUPABASE_KEY = 'sb_publishable_s69OuM-3dx3J8xLWpC1NhA_LRRbvW31'

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

function settings(env) {
  const prod = String(env.POWEROFFICE_ENV || '').trim().toLowerCase().startsWith('prod')
  const s = {
    production: prod,
    tokenUrl: prod ? 'https://goapi.poweroffice.net/OAuth/Token' : 'https://goapi.poweroffice.net/Demo/OAuth/Token',
    apiUrl: prod ? 'https://goapi.poweroffice.net/v2' : 'https://goapi.poweroffice.net/Demo/v2',
    appKey: (env.POWEROFFICE_APPLICATION_KEY || '').trim(),
    clientKey: (env.POWEROFFICE_CLIENT_KEY || '').trim(),
    subKey: (env.POWEROFFICE_SUBSCRIPTION_KEY || '').trim(),
    product: (env.POWEROFFICE_PRODUCT_CODE || '').trim(),
    department: String(env.POWEROFFICE_DEPARTMENT_CODE ?? '3').trim(),
    autoSend: String(env.POWEROFFICE_SEND || 'auto').trim().toLowerCase() !== 'draft',
  }
  s.missing = [
    !s.appKey && 'POWEROFFICE_APPLICATION_KEY',
    !s.clientKey && 'POWEROFFICE_CLIENT_KEY',
    !s.subKey && 'POWEROFFICE_SUBSCRIPTION_KEY',
    !s.product && 'POWEROFFICE_PRODUCT_CODE',
  ].filter(Boolean)
  return s
}

// --- Supabase (as the signed-in user) ---------------------------------------
function db(env, request) {
  const url = (env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).trim().replace(/\/+$/, '').replace(/\/(rest|auth|storage)\/v1$/, '')
  const key = (env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_KEY).trim()
  const auth = request.headers.get('authorization') || ''
  const rpc = async (fn, args) => {
    const r = await fetch(`${url}/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { apikey: key, authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify(args),
    })
    const text = await r.text()
    const data = text ? JSON.parse(text) : null
    if (!r.ok) throw new Error(data?.message || `Databasefeil (${r.status})`)
    return data
  }
  return { rpc, signedIn: /^Bearer\s+\S+/i.test(auth) }
}

// --- PowerOffice --------------------------------------------------------------
let cachedToken = null // { key, token, expires }

async function token(s) {
  const cacheKey = s.tokenUrl + s.clientKey
  if (cachedToken && cachedToken.key === cacheKey && cachedToken.expires > Date.now() + 60_000) return cachedToken.token
  const r = await fetch(s.tokenUrl, {
    method: 'POST',
    headers: {
      authorization: 'Basic ' + btoa(`${s.appKey}:${s.clientKey}`),
      'Ocp-Apim-Subscription-Key': s.subKey,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok || !data.access_token) {
    throw new Error(`PowerOffice godtok ikke nøklene (${r.status}${data.error ? ': ' + data.error : ''}). Sjekk nøklene og at POWEROFFICE_ENV er riktig.`)
  }
  cachedToken = { key: cacheKey, token: data.access_token, expires: Date.now() + (Number(data.expires_in) || 1200) * 1000 }
  return data.access_token
}

async function po(s, method, path, body) {
  const r = await fetch(s.apiUrl + path, {
    method,
    headers: {
      authorization: 'Bearer ' + (await token(s)),
      'Ocp-Apim-Subscription-Key': s.subKey,
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await r.text()
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = text }
  if (!r.ok) {
    const detail = typeof data === 'string' ? data
      : data?.detail || data?.title || data?.message || (data?.errors ? JSON.stringify(data.errors) : '') || ''
    throw new Error(`PowerOffice svarte ${r.status}${detail ? ': ' + String(detail).slice(0, 500) : ''}`)
  }
  return data
}

const date = d => (d ? d.split('-').reverse().join('.') : '')
const place = p => [p?.company, p?.city].filter(Boolean).join(', ')
const n = v => new Intl.NumberFormat('nb-NO', { maximumFractionDigits: 1 }).format(Number(v) || 0)

// One invoice line per order, e.g. "TO-1004 03.12.2026: Firma AS, Oslo → Kunde AS, Bergen (3 kolli, 120 kg)"
export function lineText(o) {
  const when = date(o.pickup_date || o.delivery_date)
  const goods = Number(o.colli) ? ` (${n(o.colli)} kolli${Number(o.weight) ? ', ' + n(o.weight) + ' kg' : ''})` : ''
  const refs = [o.sender?.reference, o.receiver?.reference].filter(Boolean)
  const ref = refs.length ? `. Ref: ${refs.join(' / ')}` : ''
  return `${o.order_no}${when ? ' ' + when : ''}: ${place(o.sender)} → ${place(o.receiver)}${goods}${ref}`.slice(0, 500)
}

export function salesOrder(inv, s) {
  const today = new Date().toISOString().slice(0, 10)
  return {
    customerNo: Number(inv.customer_no),
    externalImportReference: `booking-${inv.id}`,
    salesOrderDate: today,
    departmentCode: s.department || undefined,
    customerReference: inv.orders.length === 1 ? inv.orders[0].order_no : undefined,
    salesOrderLines: inv.orders.map((o, i) => ({
      productCode: s.product,
      departmentCode: s.department || undefined,
      description: lineText(o),
      quantity: 1,
      productUnitPrice: Number(o.price),
      sortOrder: i,
    })),
  }
}

// --- Endpoints ----------------------------------------------------------------
export async function invoiceConfig(request, env) {
  const s = settings(env)
  return json({ ready: s.missing.length === 0, missing: s.missing, production: s.production, autoSend: s.autoSend })
}

export async function invoice(request, env) {
  const s = settings(env)
  const { rpc, signedIn } = db(env, request)
  if (!signedIn) return json({ error: 'Ikke innlogget' }, 401)
  if (s.missing.length) return json({ error: 'PowerOffice er ikke satt opp. Mangler: ' + s.missing.join(', ') }, 400)

  let body
  try { body = await request.json() } catch { return json({ error: 'Ugyldig forespørsel' }, 400) }
  const ids = Array.isArray(body?.order_ids) ? body.order_ids.map(String) : []
  const kind = body?.kind === 'single' ? 'single' : 'combined'

  // Check the keys before any order is reserved
  try { await token(s) } catch (e) { return json({ error: e.message }, 502) }

  let invoices
  try { invoices = await rpc('start_invoicing', { p_order_ids: ids, p_kind: kind }) } catch (e) { return json({ error: e.message }, 400) }

  const results = []
  for (const inv of invoices) {
    const r = { id: inv.id, customer: inv.customer_name, amount: inv.amount, orders: inv.orders.map(o => o.order_no) }
    try {
      const created = await po(s, 'POST', '/SalesOrders/Complete', salesOrder(inv, s))
      const poId = created?.id ?? created?.Id
      const poNo = created?.salesOrderNo ?? created?.SalesOrderNo ?? null
      let sent = false
      if (s.autoSend && poId) {
        try {
          await po(s, 'POST', `/SalesOrders/${poId}/createAndSendInvoice`, { deliveryType: 'Auto' })
          sent = true
        } catch (e) {
          r.warning = 'Ordren ble laget i PowerOffice, men kunne ikke sendes automatisk: ' + e.message
        }
      }
      await rpc('finish_invoicing', { p_invoice_id: inv.id, p_poweroffice_id: poId ? String(poId) : null, p_order_no: poNo != null ? String(poNo) : null, p_sent: sent })
      Object.assign(r, { ok: true, sent, poweroffice_order_no: poNo })
    } catch (e) {
      r.ok = false
      r.error = e.message
      await rpc('fail_invoicing', { p_invoice_id: inv.id, p_error: e.message }).catch(() => {})
    }
    results.push(r)
  }
  return json({ results, production: s.production })
}
