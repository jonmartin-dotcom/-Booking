// Fakturering mot Unimicro (https://developer.unimicro.no).
//
// Innstillingene ligger i Cloudflare (Workers & Pages → booking → Settings → Variables and secrets):
//   UNIMICRO_CLIENT_ID      Client ID for serverklienten i Unimicro Developer Portal
//   UNIMICRO_PRIVATE_KEY    Privatnøkkelen til sertifikatet (PEM, "-----BEGIN PRIVATE KEY-----"). Type: Secret.
//   UNIMICRO_COMPANY_KEY    CompanyKey for Spring Nova Logistikk AS i Unimicro
//   UNIMICRO_PRODUCT        Produktnummeret for frakt i Unimicro. Produktet bestemmer salgskonto og MVA.
//   UNIMICRO_PRODUCT_VAT_FREE  Produktnummeret for momsfri importfrakt (ordrer merket «Momsfri importfrakt»)
//   UNIMICRO_DEPARTMENT     Avdelingen fakturaen føres på, nummer eller navn (standard: Transport). Tom = ingen.
//   UNIMICRO_ENV            "test" eller "production" (standard: test)
//   UNIMICRO_SEND           "auto" (standard): fakturer og send til kunden (EHF, eFaktura eller e-post etter
//                           kundens utsendelsesplan). "invoice": fakturer, men ikke send. "draft": bare fakturakladd.
//   UNIMICRO_CERTIFICATE    Valgfritt: sertifikatet (PEM). Brukes bare til å merke innloggingen med tommelavtrykket.
//
// Brukerens Supabase-innlogging sendes med, og databasen sjekker faktureringstilgangen.

const DEFAULT_SUPABASE_URL = 'https://bwgvagldfnfsritmmbzh.supabase.co'
const DEFAULT_SUPABASE_KEY = 'sb_publishable_s69OuM-3dx3J8xLWpC1NhA_LRRbvW31'

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })

function settings(env) {
  const prod = String(env.UNIMICRO_ENV || '').trim().toLowerCase().startsWith('prod')
  const mode = String(env.UNIMICRO_SEND || 'auto').trim().toLowerCase()
  const s = {
    production: prod,
    tokenUrl: prod ? 'https://login.unimicro.no/connect/token' : 'https://test-login.unimicro.no/connect/token',
    apiUrl: prod ? 'https://app.unimicro.no/api' : 'https://test.unimicro.no/api',
    clientId: (env.UNIMICRO_CLIENT_ID || '').trim(),
    privateKey: (env.UNIMICRO_PRIVATE_KEY || '').trim(),
    certificate: (env.UNIMICRO_CERTIFICATE || '').trim(),
    companyKey: (env.UNIMICRO_COMPANY_KEY || '').trim(),
    product: (env.UNIMICRO_PRODUCT || '').trim(),
    productVatFree: (env.UNIMICRO_PRODUCT_VAT_FREE || '').trim(),
    department: String(env.UNIMICRO_DEPARTMENT ?? 'Transport').trim(),
    mode: ['draft', 'invoice'].includes(mode) ? mode : 'auto',
  }
  s.missing = [
    !s.clientId && 'UNIMICRO_CLIENT_ID',
    !s.privateKey && 'UNIMICRO_PRIVATE_KEY',
    !s.companyKey && 'UNIMICRO_COMPANY_KEY',
    !s.product && 'UNIMICRO_PRODUCT',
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

// --- Unimicro login: client credentials with a certificate-signed JWT ----------
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const b64urlText = text => b64url(new TextEncoder().encode(text))
const pemBytes = pem => Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '')), c => c.charCodeAt(0))

async function clientAssertion(s) {
  if (/BEGIN RSA PRIVATE KEY|BEGIN ENCRYPTED/.test(s.privateKey)) {
    throw new Error('UNIMICRO_PRIVATE_KEY må være en ukryptert nøkkel som starter med "-----BEGIN PRIVATE KEY-----" (se README).')
  }
  const key = await crypto.subtle.importKey('pkcs8', pemBytes(s.privateKey), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const header = { alg: 'RS256', typ: 'JWT' }
  if (s.certificate) header.x5t = b64url(await crypto.subtle.digest('SHA-1', pemBytes(s.certificate)))
  const now = Math.floor(Date.now() / 1000)
  const payload = { iss: s.clientId, sub: s.clientId, aud: s.tokenUrl, jti: crypto.randomUUID(), iat: now, nbf: now, exp: now + 60 }
  const unsigned = `${b64urlText(JSON.stringify(header))}.${b64urlText(JSON.stringify(payload))}`
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned))
  return `${unsigned}.${b64url(sig)}`
}

let cachedToken = null // { key, token, expires }

async function token(s) {
  const cacheKey = s.tokenUrl + s.clientId
  if (cachedToken && cachedToken.key === cacheKey && cachedToken.expires > Date.now() + 60_000) return cachedToken.token
  const r = await fetch(s.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: s.clientId,
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await clientAssertion(s),
      scope: 'AppFramework',
    }),
  })
  const data = await r.json().catch(() => ({}))
  if (!r.ok || !data.access_token) {
    throw new Error(`Unimicro godtok ikke innloggingen (${r.status}${data.error ? ': ' + data.error : ''}). Sjekk client ID, sertifikatet og at UNIMICRO_ENV er riktig.`)
  }
  cachedToken = { key: cacheKey, token: data.access_token, expires: Date.now() + (Number(data.expires_in) || 3600) * 1000 }
  return data.access_token
}

async function um(s, method, path, body) {
  const r = await fetch(`${s.apiUrl}/${path}`, {
    method,
    headers: {
      authorization: 'Bearer ' + (await token(s)),
      CompanyKey: s.companyKey,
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
      : data?.Message || data?.message || data?.Messages?.[0]?.Message || data?.title || (data ? JSON.stringify(data) : '')
    const err = new Error(`Unimicro svarte ${r.status}${detail ? ': ' + String(detail).slice(0, 500) : ''}`)
    err.status = r.status
    throw err
  }
  return data
}

const q = v => `'${String(v).replace(/'/g, "''")}'`
const first = async (s, path) => {
  const list = await um(s, 'GET', path)
  return Array.isArray(list) ? list[0] : null
}

// Looks up the ids we need once per request: product (with VAT type) and department
async function lookups(s) {
  const product = await first(s, `biz/products?filter=PartName eq ${q(s.product)}&select=ID,PartName,Name,VatTypeID&top=1`)
  if (!product) throw new Error(`Fant ikke produktet "${s.product}" i Unimicro. Sjekk UNIMICRO_PRODUCT.`)
  let productVatFree = null
  if (s.productVatFree) {
    productVatFree = await first(s, `biz/products?filter=PartName eq ${q(s.productVatFree)}&select=ID,PartName,Name,VatTypeID&top=1`)
    if (!productVatFree) throw new Error(`Fant ikke produktet "${s.productVatFree}" i Unimicro. Sjekk UNIMICRO_PRODUCT_VAT_FREE.`)
  }
  let department = null
  if (s.department) {
    const filter = /^\d+$/.test(s.department) ? `DepartmentNumber eq ${q(s.department)}` : `Name eq ${q(s.department)}`
    department = await first(s, `biz/departments?filter=${filter}&select=ID,Name,DepartmentNumber&top=1`)
    if (!department) throw new Error(`Fant ikke avdelingen "${s.department}" i Unimicro. Sjekk UNIMICRO_DEPARTMENT.`)
  }
  return { product, productVatFree, department }
}

async function findCustomer(s, inv) {
  const no = String(inv.customer_no || '').trim()
  let c = /^\d+$/.test(no) ? await first(s, `biz/customers?filter=CustomerNumber eq ${no}&select=ID,CustomerNumber&top=1`) : null
  if (!c && inv.org_no) c = await first(s, `biz/customers?filter=OrgNumber eq ${q(inv.org_no)}&select=ID,CustomerNumber&top=1`)
  if (!c) throw new Error(`Fant ikke kunden ${inv.customer_name} (kundenr. ${no || '–'}) i Unimicro`)
  return c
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
  return `${o.order_no}${when ? ' ' + when : ''}: ${place(o.sender)} → ${place(o.receiver)}${goods}${ref}`.slice(0, 250)
}

export function invoiceBody(inv, customer, { product, productVatFree, department }) {
  const dims = department ? { DepartmentID: department.ID } : undefined
  return {
    CustomerID: customer.ID,
    InvoiceDate: new Date().toISOString().slice(0, 10),
    YourReference: inv.orders.length === 1 ? inv.orders[0].order_no : undefined,
    DefaultDimensions: dims,
    Items: inv.orders.map((o, i) => {
      if (o.vat_free && !productVatFree) throw new Error(`${o.order_no} er momsfri importfrakt, men UNIMICRO_PRODUCT_VAT_FREE er ikke satt`)
      const p = o.vat_free ? productVatFree : product
      return {
      ProductID: p.ID,
      ItemText: lineText(o),
      NumberOfItems: 1,
      PriceExVat: Number(o.price),
      VatTypeID: p.VatTypeID ?? undefined,
      Dimensions: dims ? { ...dims } : undefined,
      SortIndex: i,
      }
    }),
  }
}

// Calls an action, trying PUT first and POST if the endpoint wants that
async function action(s, path) {
  try { return await um(s, 'PUT', path) } catch (e) {
    if (e.status === 405 || e.status === 404) return um(s, 'POST', path)
    throw e
  }
}

// --- Endpoints ----------------------------------------------------------------
export async function invoiceConfig(request, env) {
  const s = settings(env)
  return json({ ready: s.missing.length === 0, missing: s.missing, production: s.production, autoSend: s.mode === 'auto', mode: s.mode, system: 'Unimicro' })
}

export async function invoice(request, env) {
  const s = settings(env)
  const { rpc, signedIn } = db(env, request)
  if (!signedIn) return json({ error: 'Ikke innlogget' }, 401)
  if (s.missing.length) return json({ error: 'Unimicro er ikke satt opp. Mangler: ' + s.missing.join(', ') }, 400)

  let body
  try { body = await request.json() } catch { return json({ error: 'Ugyldig forespørsel' }, 400) }
  const ids = Array.isArray(body?.order_ids) ? body.order_ids.map(String) : []
  const kind = body?.kind === 'single' ? 'single' : 'combined'

  // Check the login, product and department before any order is reserved
  let refs
  try { refs = await lookups(s) } catch (e) { return json({ error: e.message }, 502) }

  let invoices
  try { invoices = await rpc('start_invoicing', { p_order_ids: ids, p_kind: kind }) } catch (e) { return json({ error: e.message }, 400) }

  const results = []
  for (const inv of invoices) {
    const r = { id: inv.id, customer: inv.customer_name, amount: inv.amount, orders: inv.orders.map(o => o.order_no) }
    let created = null
    try {
      const customer = await findCustomer(s, inv)
      created = await um(s, 'POST', 'biz/invoices', invoiceBody(inv, customer, refs))
    } catch (e) {
      Object.assign(r, { ok: false, error: e.message })
      await rpc('fail_invoicing', { p_invoice_id: inv.id, p_error: e.message }).catch(() => {})
      results.push(r)
      continue
    }

    // The draft exists in Unimicro now, so the orders count as invoiced from here on
    const id = created?.ID
    let status = 'created'
    let invoiceNo = null
    try {
      if (s.mode !== 'draft') {
        const done = await action(s, `biz/invoices/${id}?action=invoice`)
        invoiceNo = done?.InvoiceNumber ?? (await um(s, 'GET', `biz/invoices/${id}?select=ID,InvoiceNumber`))?.InvoiceNumber ?? null
        status = 'invoiced'
      }
      if (s.mode === 'auto') {
        await action(s, `biz/distributions?action=distribute&id=${id}&entityType=Models.Sales.CustomerInvoice`)
        status = 'sent'
      }
    } catch (e) {
      r.warning = (status === 'created' ? 'Fakturakladden ble laget i Unimicro, men ble ikke fakturert: ' : 'Fakturaen ble laget i Unimicro, men ble ikke sendt: ') + e.message
    }
    await rpc('finish_invoicing', {
      p_invoice_id: inv.id, p_accounting_id: id != null ? String(id) : null,
      p_invoice_no: invoiceNo != null ? String(invoiceNo) : null, p_status: status, p_note: r.warning || '',
    }).catch(e => { r.warning = (r.warning ? r.warning + ' ' : '') + 'Kunne ikke lagre i bookingsystemet: ' + e.message })
    Object.assign(r, { ok: true, status, sent: status === 'sent', invoice_no: invoiceNo })
    results.push(r)
  }
  return json({ results, production: s.production })
}
