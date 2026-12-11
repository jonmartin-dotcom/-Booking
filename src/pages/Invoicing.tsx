import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/data'
import { STATUSES, billToId, errText, fmtDate, nok, statusLabel } from '../lib/format'
import type { Contact, Invoice, Order } from '../lib/types'
import { Dialog, useConfirm } from '../ui'
import { download } from '../lib/xlsx'
import { DEFAULT_LINE_TEXT, DEFAULT_PRODUCT, DEFAULT_VAT_FREE_PRODUCT, powerOfficeFile, type FileSettings, type InvoicePayload } from '../lib/poweroffice-file'

type Config = { ready: boolean; missing: string[]; production: boolean; autoSend: boolean; mode: 'auto' | 'invoice' | 'draft' }
type Result = { id: string; customer: string; amount: number; orders: string[]; ok: boolean; status?: 'exported' | 'created' | 'invoiced' | 'sent'; invoice_no?: string | null; error?: string; warning?: string }

const SETTINGS_KEY = 'poweroffice-file-settings'
const loadSettings = (): FileSettings => {
  try { return { productCode: '', departmentCode: '3', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') } } catch { return { productCode: '', departmentCode: '3' } }
}
const fileName = (invs: InvoicePayload[]) => `poweroffice-ordre-${new Date().toISOString().slice(0, 10)}-${invs.map(i => i.doc_no).sort()[0]}.xlsx`

const billTo = (o: Order) => billToId(o)
const open = (o: Order) => o.status !== 'cancelled' && o.status !== 'invoiced' && !o.invoice_id
const INVOICE_STATUS: Record<Invoice['status'], string> = {
  pending: 'Sendes…', exported: 'Med i importfil til PowerOffice', created: 'Fakturakladd i Unimicro', invoiced: 'Fakturert i Unimicro, ikke sendt', sent: 'Sendt til kunden', failed: 'Feilet',
}

export default function Invoicing() {
  const { orders, contacts, loading, refresh } = useData()
  const confirm = useConfirm()
  const [customer, setCustomer] = useState('')
  const [status, setStatus] = useState('')
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [ask, setAsk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<Result[] | null>(null)
  const [msg, setMsg] = useState<{ t: string; cls?: string }>({ t: '' })
  const [config, setConfig] = useState<Config | null>(null)
  const [history, setHistory] = useState<Invoice[]>([])
  const [fileSettings, setFileSettings] = useState(loadSettings)
  // Until Unimicro is connected, invoicing makes an import file for PowerOffice Go
  const fileMode = !config?.ready

  const contactById = useMemo(() => new Map(contacts.map(c => [c.id, c])), [contacts])
  const loadHistory = useCallback(() => {
    supabase.from('invoices').select('*').order('created_at', { ascending: false }).limit(30)
      .then(({ data, error }) => { if (!error) setHistory(data as Invoice[]) })
  }, [])
  useEffect(() => {
    loadHistory()
    fetch('/api/invoice/config').then(r => (r.ok ? r.json() : null)).then(setConfig).catch(() => setConfig(null))
  }, [loadHistory])

  // Uninvoiced orders grouped by the customer who pays
  const groups = useMemo(() => {
    const m = new Map<string, { id: string; name: string; contact?: Contact; orders: Order[]; sum: number }>()
    for (const o of orders.filter(open)) {
      const id = billTo(o) || 'none'
      const c = contactById.get(id)
      const g = m.get(id) ?? { id, name: c?.company ?? 'Uten fakturakunde i kontaktboken', contact: c, orders: [], sum: 0 }
      g.orders.push(o); g.sum += Number(o.price_customer) || 0
      m.set(id, g)
    }
    return [...m.values()].sort((a, b) => (a.id === 'none' ? 1 : 0) - (b.id === 'none' ? 1 : 0) || a.name.localeCompare(b.name, 'nb'))
  }, [orders, contactById])

  const list = useMemo(() => {
    const g = customer === '*' ? groups : groups.filter(x => x.id === customer)
    return g.flatMap(x => x.orders).filter(o => !status || o.status === status).sort((a, b) => (a.pickup_date || a.created_at).localeCompare(b.pickup_date || b.created_at))
  }, [groups, customer, status])

  // Why an order cannot be invoiced yet (empty when it can)
  const problem = (o: Order) => {
    const c = contactById.get(billTo(o))
    if (!c) return 'Mangler fakturakunde: velg avsender, mottaker eller fraktbetaler fra kontaktboken på ordren'
    if (fileMode && !/^\d+$/.test(c.customer_no.trim())) return `${c.company} mangler kundenummer i kontaktboken`
    if (!/^\d+$/.test(c.customer_no.trim()) && !c.org_no.trim()) return `${c.company} mangler kundenummer og org.nr. i kontaktboken`
    if (!Number(o.price_customer)) return 'Mangler pris til kunde'
    return ''
  }
  const ok = list.filter(o => !problem(o))
  const chosen = orders.filter(o => sel.has(o.id) && open(o))
  const chosenSum = chosen.reduce((a, o) => a + (Number(o.price_customer) || 0), 0)
  const chosenCustomers = new Set(chosen.map(billTo)).size
  const allOn = ok.length > 0 && ok.every(o => sel.has(o.id))

  const toggle = (id: string, on: boolean) => setSel(s => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n })
  const pickCustomer = (id: string) => { setCustomer(id); setSel(new Set()); setResults(null); setMsg({ t: '' }) }

  async function runFile(kind: 'combined' | 'single') {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(fileSettings))
    setBusy(true); setMsg({ t: 'Lager fil…' })
    let invs: InvoicePayload[] = []
    try {
      const { data, error } = await supabase.rpc('start_invoicing', { p_order_ids: chosen.map(o => o.id), p_kind: kind })
      if (error) throw error
      invs = data as InvoicePayload[]
      try {
        download(powerOfficeFile(invs, fileSettings), fileName(invs))
      } catch (e) {
        await Promise.all(invs.map(i => supabase.rpc('fail_invoicing', { p_invoice_id: i.id, p_error: 'Kunne ikke lage fil: ' + errText(e) })))
        throw e
      }
      const done = await Promise.all(invs.map(i => supabase.rpc('finish_invoicing', { p_invoice_id: i.id, p_accounting_id: null, p_invoice_no: String(i.doc_no), p_status: 'exported' })))
      const failed = done.find(d => d.error)
      setResults(invs.map(i => ({ id: i.id, customer: i.customer_name, amount: i.amount, orders: i.orders.map(o => o.order_no), ok: true, status: 'exported' as const, invoice_no: String(i.doc_no) })))
      setMsg(failed
        ? { t: 'Filen er lastet ned, men ordrene ble ikke merket fakturert: ' + errText(failed.error), cls: 'err' }
        : { t: `Filen er lastet ned med ${invs.length} ${invs.length === 1 ? 'faktura' : 'fakturaer'}. Importer den i PowerOffice.`, cls: 'good' })
      setSel(new Set()); setAsk(false)
    } catch (e) {
      setMsg({ t: errText(e), cls: 'err' }); setAsk(false)
    } finally {
      setBusy(false); refresh(); loadHistory()
    }
  }

  async function downloadAgain(inv: Invoice) {
    const { data, error } = await supabase.rpc('invoice_json', { p_invoice_id: inv.id })
    if (error || !data) { setMsg({ t: 'Kunne ikke hente fakturaen: ' + errText(error), cls: 'err' }); return }
    const p = data as InvoicePayload
    download(powerOfficeFile([p], fileSettings), fileName([p]))
  }

  async function run(kind: 'combined' | 'single') {
    if (fileMode) return runFile(kind)
    setBusy(true); setMsg({ t: 'Sender til Unimicro…' })
    try {
      const { data } = await supabase.auth.getSession()
      const r = await fetch('/api/invoice', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (data.session?.access_token ?? '') },
        body: JSON.stringify({ kind, order_ids: chosen.map(o => o.id) }),
      })
      const body = await r.json().catch(() => ({ error: `Serveren svarte ${r.status}` }))
      if (!r.ok) throw new Error(body.error || `Serveren svarte ${r.status}`)
      const res = body.results as Result[]
      setResults(res)
      const good = res.filter(x => x.ok).length
      setMsg(good === res.length
        ? { t: `${good} ${good === 1 ? 'faktura' : 'fakturaer'} laget i Unimicro.`, cls: 'good' }
        : { t: `${good} av ${res.length} fakturaer gikk gjennom. Se feilene under.`, cls: 'err' })
      setSel(new Set()); setAsk(false)
    } catch (e) {
      setMsg({ t: errText(e), cls: 'err' }); setAsk(false)
    } finally {
      setBusy(false); refresh(); loadHistory()
    }
  }

  async function release(inv: Invoice) {
    const yes = await confirm.ask(`Frigi ordrene på fakturaen til ${inv.customer_name}? Sjekk først i Unimicro at fakturaen ikke ble laget.`, 'Frigi ordrene')
    if (!yes) return
    const { error } = await supabase.rpc('fail_invoicing', { p_invoice_id: inv.id, p_error: 'Frigitt manuelt' })
    setMsg(error ? { t: errText(error), cls: 'err' } : { t: 'Ordrene er frigitt og kan faktureres på nytt.', cls: 'good' })
    refresh(); loadHistory()
  }

  return (
    <>
      <div className="sheet">
        <h2>Fakturering <small>{groups.length ? `${orders.filter(open).length} ufakturerte ordrer hos ${groups.length} kunder` : ''}</small></h2>
        {fileMode && (
          <p className="note">Fakturer lager en fil du importerer i PowerOffice Go (Meny → Import → Standardimport). Ordrene merkes som fakturert når filen lages.</p>
        )}
        {config?.ready && !config.production && (
          <div className="warn" style={{ display: 'block' }}>Testmodus: fakturaene går til Unimicro sitt testmiljø, ikke til regnskapet.</div>
        )}
        <div className="pick">
          <div>
            <label htmlFor="inv-cust">Kunde</label>
            <select id="inv-cust" value={customer} onChange={e => pickCustomer(e.target.value)}>
              <option value="">Velg kunde…</option>
              <option value="*">Alle kunder</option>
              {groups.map(g => (
                <option key={g.id} value={g.id}>{g.name} · {g.orders.length} ordre · {nok(g.sum)}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="inv-status">Status</label>
            <select id="inv-status" value={status} onChange={e => { setStatus(e.target.value); setSel(new Set()) }}>
              <option value="">Alle ufakturerte</option>
              {STATUSES.filter(x => x.id !== 'invoiced' && x.id !== 'cancelled').map(x => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
          </div>
        </div>

        {customer !== '' && (
          <div className="scroll">
            <table className="stack">
              <thead>
                <tr>
                  <th style={{ width: 44 }}>
                    <input type="checkbox" aria-label="Velg alle" style={{ width: 20, minHeight: 20, margin: 0 }} checked={allOn} disabled={!ok.length}
                      onChange={e => setSel(e.target.checked ? new Set(ok.map(o => o.id)) : new Set())} />
                  </th>
                  <th>Ordre</th><th>Kunde</th><th>Fra</th><th>Til</th><th>Status</th><th className="num">Beløp</th>
                </tr>
              </thead>
              <tbody>
                {list.map(o => {
                  const why = problem(o)
                  return (
                    <tr key={o.id} style={{ cursor: why ? 'default' : 'pointer' }} onClick={() => !why && toggle(o.id, !sel.has(o.id))}>
                      <td data-l="Velg">
                        <input type="checkbox" aria-label={'Velg ' + o.order_no} style={{ width: 20, minHeight: 20, margin: 0 }}
                          checked={sel.has(o.id)} disabled={!!why} onClick={e => e.stopPropagation()} onChange={e => toggle(o.id, e.target.checked)} />
                      </td>
                      <td data-l="Ordre">
                        <Link className="link" to={`/ordre/${o.id}`} onClick={e => e.stopPropagation()}><strong>{o.order_no}</strong></Link>
                        <small>{fmtDate(o.pickup_date || o.created_at)}</small>
                        {why && <small style={{ color: 'var(--bad)' }}>{why}</small>}
                      </td>
                      <td data-l="Kunde">{contactById.get(billTo(o))?.company ?? '–'}<small>Kundenr. {contactById.get(billTo(o))?.customer_no || '–'}</small></td>
                      <td data-l="Fra">{o.sender?.company}<small>{o.sender?.zip} {o.sender?.city}</small></td>
                      <td data-l="Til">{o.receiver?.company}<small>{o.receiver?.zip} {o.receiver?.city}</small></td>
                      <td data-l="Status"><span className={'pill ' + o.status}>{statusLabel(o.status)}</span></td>
                      <td data-l="Beløp" className="num">{nok(o.price_customer)}{o.vat_free && <small>Momsfri import</small>}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {!list.length && <div className="empty">{loading ? 'Laster…' : 'Ingen ufakturerte ordrer.'}</div>}
          </div>
        )}
        {customer === '' && <div className="empty">{loading ? 'Laster…' : groups.length ? 'Velg en kunde for å se ordrene som ikke er fakturert.' : 'Alle ordrer er fakturert.'}</div>}
      </div>

      {(customer !== '' || msg.t) && (
        <div className="bar" style={{ marginBottom: 18 }}>
          <span className={'msg ' + (msg.cls ?? '')}>{msg.t || (chosen.length ? `${chosen.length} valgt · ${nok(chosenSum)} eks. mva` : 'Huk av ordrene du vil fakturere.')}</span>
          <button type="button" className="pri" disabled={!chosen.length || busy} onClick={() => { setResults(null); setMsg({ t: '' }); setAsk(true) }}>
            Fakturer{chosen.length ? ` (${chosen.length})` : ''}
          </button>
        </div>
      )}

      {results && (
        <div className="sheet">
          <h2>Resultat</h2>
          <ul className="files">
            {results.map(r => (
              <li key={r.id} style={{ display: 'block' }}>
                <strong>{r.customer}</strong> · {r.orders.join(', ')} · {nok(r.amount)}
                <small style={{ display: 'block', color: r.ok ? 'var(--ok)' : 'var(--bad)' }}>
                  {r.ok ? `${INVOICE_STATUS[r.status ?? 'created']}${r.invoice_no ? (r.status === 'exported' ? `, ordrenr. ${r.invoice_no}` : `, fakturanr. ${r.invoice_no}`) : ''}` : r.error}
                </small>
                {r.warning && <small style={{ display: 'block', color: 'var(--bad)' }}>{r.warning}</small>}
              </li>
            ))}
          </ul>
          {results.some(r => r.ok && r.status === 'exported') && <p className="note">Importer filen i PowerOffice Go: Meny → Import → Standardimport → Velg fil → Last opp → Importer. Fakturaene ligger da under Fakturering → Ordre.</p>}
          {results.some(r => r.ok && r.status !== 'sent' && r.status !== 'exported') && <p className="note">Åpne Unimicro → Salg → Faktura for å se over og sende fakturaene som ikke ble sendt.</p>}
        </div>
      )}

      <Dialog open={ask} onClose={() => !busy && setAsk(false)} title="Hvordan vil du fakturere?">
        <p>{chosen.length} ordre{chosenCustomers > 1 ? ` til ${chosenCustomers} kunder` : ''}, til sammen {nok(chosenSum)} eks. mva.</p>
        <div style={{ display: 'grid', gap: 10 }}>
          <button type="button" className="pri" disabled={busy} onClick={() => run('combined')} style={{ textAlign: 'left', padding: '10px 16px' }}>
            Samlefaktura
            <small style={{ display: 'block', fontWeight: 400 }}>
              {chosenCustomers > 1 ? `Én faktura per kunde (${chosenCustomers} fakturaer)` : 'Én faktura'} med én linje per oppdrag
            </small>
          </button>
          <button type="button" disabled={busy} onClick={() => run('single')} style={{ textAlign: 'left', padding: '10px 16px' }}>
            Enkeltfakturaer
            <small style={{ display: 'block', fontWeight: 400 }}>Én faktura per oppdrag ({chosen.length} fakturaer)</small>
          </button>
        </div>
        {fileMode && (
          <div className="grid" style={{ marginTop: 14 }}>
            <div className="c3">
              <label htmlFor="po-product">Produkt i PowerOffice</label>
              <input id="po-product" placeholder={DEFAULT_PRODUCT} value={fileSettings.productCode} onChange={e => setFileSettings(f => ({ ...f, productCode: e.target.value }))} />
            </div>
            <div className="c3">
              <label htmlFor="po-product-vf">Produkt for momsfri importfrakt</label>
              <input id="po-product-vf" placeholder={DEFAULT_VAT_FREE_PRODUCT} value={fileSettings.vatFreeProductCode ?? ''} onChange={e => setFileSettings(f => ({ ...f, vatFreeProductCode: e.target.value }))} />
            </div>
            <div className="c3">
              <label htmlFor="po-text">Standard fakturatekst</label>
              <input id="po-text" placeholder={DEFAULT_LINE_TEXT} value={fileSettings.lineText ?? ''} onChange={e => setFileSettings(f => ({ ...f, lineText: e.target.value }))} />
            </div>
            <div className="c3">
              <label htmlFor="po-dept">Avdelingskode</label>
              <input id="po-dept" value={fileSettings.departmentCode} onChange={e => setFileSettings(f => ({ ...f, departmentCode: e.target.value }))} />
            </div>
          </div>
        )}
        <p className="note" style={{ marginTop: 12 }}>
          {fileMode ? 'Du får en fil (.xlsx) som importeres i PowerOffice Go. Hvert oppdrag får fakturateksten fra ordren (ellers standardteksten), dato, kolli, vekt, avsender, mottaker og referanse. Produktene FRAKT og FRAKT-IMPORT (momsfri) opprettes i PowerOffice første gang hvis de ikke finnes.' : config?.mode === 'draft' ? 'Fakturaene legges som kladd i Unimicro, der du ser over og sender dem.' : config?.mode === 'invoice' ? 'Fakturaene bokføres i Unimicro, og du sender dem derfra.' : 'Fakturaene bokføres i Unimicro og sendes til kunden med en gang.'}
        </p>
        <div className="row"><button type="button" disabled={busy} onClick={() => setAsk(false)}>Avbryt</button></div>
      </Dialog>

      <div className="sheet">
        <h2>Siste fakturaer</h2>
        <div className="scroll">
          <table className="stack">
            <thead><tr><th>Dato</th><th>Kunde</th><th>Type</th><th>Regnskap</th><th className="num">Beløp</th><th></th></tr></thead>
            <tbody>
              {history.map(inv => {
                const stuck = inv.status === 'pending' && Date.now() - new Date(inv.created_at).getTime() > 5 * 60_000
                return (
                  <tr key={inv.id} style={{ cursor: 'default' }}>
                    <td data-l="Dato">{fmtDate(inv.created_at)}</td>
                    <td data-l="Kunde">{inv.customer_name}<small>Kundenr. {inv.customer_no}</small></td>
                    <td data-l="Type">{inv.kind === 'combined' ? 'Samlefaktura' : 'Enkeltfaktura'}</td>
                    <td data-l="Regnskap">
                      {INVOICE_STATUS[inv.status]}{inv.invoice_no ? (inv.status === 'exported' ? `, ordrenr. ${inv.invoice_no}` : `, fakturanr. ${inv.invoice_no}`) : ''}
                      {inv.error && <small style={{ color: 'var(--bad)' }}>{inv.error}</small>}
                    </td>
                    <td data-l="Beløp" className="num">{nok(inv.amount)}</td>
                    <td>
                      {stuck && <button type="button" onClick={() => release(inv)}>Frigi ordrene</button>}
                      {inv.status === 'exported' && <button type="button" onClick={() => downloadAgain(inv)}>Last ned fil</button>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {!history.length && <div className="empty">Ingen fakturaer ennå.</div>}
      </div>
      {confirm.node}
    </>
  )
}
