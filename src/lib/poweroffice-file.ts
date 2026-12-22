// Importfil for PowerOffice Go (Standardimport → ordreimport), .xlsx.
// Format: cellen A1 er "[Orders]", rad 2 er kolonnenavnene. For hver faktura kommer først en hoderad
// med OrderNo, OrderDate, CustomerNo, kundenavn, org.nr. og DepartmentCode (OrderNo og OrderDate gjentas på alle linjer). Så kommer hvert oppdrag som en prislinje
// (ordre, dato, kolli, vekt) fulgt av tekstlinjer med avsender, mottaker og referanse, slik
// transportørenes egne fakturaer viser det. Tekstlinjer har ingen produktkode.
// Produktene (FRAKT og FRAKT-IMPORT for momsfri importfrakt) opprettes av PowerOffice ved første import
// hvis de ikke finnes. Salgskonto/MVA settes på produktene i PowerOffice.
import type { Party } from './types'
import { xlsx } from './xlsx'

export type InvoiceOrder = {
  order_no: string; pickup_date: string | null; delivery_date: string | null
  sender: Partial<Party>; receiver: Partial<Party>; price: number; colli: number; weight: number; vat_free?: boolean; invoice_text?: string
}
export type InvoicePayload = {
  id: string; kind: 'combined' | 'single'; doc_no: number; customer_no: string; customer_name: string; org_no?: string; contact_person?: string; address?: { address?: string; zip?: string; city?: string }; amount: number
  orders: InvoiceOrder[]
}
export type FileSettings = { productCode: string; vatFreeProductCode?: string; departmentCode: string; lineText?: string }
export const DEFAULT_LINE_TEXT = 'Frakt'
// PowerOffice krever kontaktperson (Deres referanse) for EHF. Mangler den i kontaktboken, brukes denne.
export const DEFAULT_CONTACT_PERSON = 'Regnskap'
export const DEFAULT_PRODUCT = 'FRAKT'
export const DEFAULT_VAT_FREE_PRODUCT = 'FRAKT-IMPORT'

const COLUMNS = ['OrderNo', 'OrderDate', 'CustomerNo', 'ContactName', 'OrganizationNo', 'MailAddress1', 'MailPostcode', 'MailCity', 'MailCountry', 'ContactPersonFirstName', 'ContactPersonLastName', 'InvoiceDelivery', 'DepartmentCode', 'Reference', 'ProductCode', 'ProductName', 'ProductType', 'Description', 'Quantity', 'OrderLineUnitPrice', 'SortOrder']

const ddmmyyyy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}${String(d.getMonth() + 1).padStart(2, '0')}${d.getFullYear()}`
const date = (d: string | null) => (d ? d.split('-').reverse().join('.') : '')
const place = (p: Partial<Party>) => [p?.company, [p?.zip, p?.city].filter(Boolean).join(' ')].filter(Boolean).join(', ')
const n = (v: number) => new Intl.NumberFormat('nb-NO', { maximumFractionDigits: 1 }).format(Number(v) || 0)

// One line per order, e.g. "TO-1004 03.12.2026: Firma AS, Oslo → Kunde AS, Bergen (3 kolli, 120 kg)"
export function lineText(o: InvoiceOrder) {
  const when = date(o.pickup_date || o.delivery_date)
  const goods = Number(o.colli) ? ` (${n(o.colli)} kolli${Number(o.weight) ? ', ' + n(o.weight) + ' kg' : ''})` : ''
  const refs = [o.sender?.reference, o.receiver?.reference].filter(Boolean)
  const ref = refs.length ? `. Ref: ${refs.join(' / ')}` : ''
  return `${o.order_no}${when ? ' ' + when : ''}: ${place(o.sender)} → ${place(o.receiver)}${goods}${ref}`.slice(0, 250)
}

// Prislinje og tekstlinjer for ett oppdrag. Prislinjen beskriver tjenesten (fakturateksten på ordren,
// ellers standardteksten), ikke vårt interne ordrenummer, som kunden ikke kjenner.
export function orderLines(o: InvoiceOrder, defaultText = DEFAULT_LINE_TEXT) {
  const when = date(o.pickup_date || o.delivery_date)
  const goods = [Number(o.colli) ? `${n(o.colli)} kolli` : '', Number(o.weight) ? `${n(o.weight)} kg` : ''].filter(Boolean).join(', ')
  const refs = [o.sender?.reference && `avs. ${o.sender.reference}`, o.receiver?.reference && `mott. ${o.receiver.reference}`].filter(Boolean)
  return {
    price: [o.invoice_text?.trim() || defaultText.trim() || DEFAULT_LINE_TEXT, when, goods].filter(Boolean).join(' · ').slice(0, 250),
    text: [
      `Avsender: ${place(o.sender)}`,
      `Mottaker: ${place(o.receiver)}`,
      refs.length ? `Referanse: ${refs.join(', ')}` : '',
    ].filter(Boolean).map(t => t.slice(0, 250)),
  }
}

// «Kari Nordmann» → ['Kari', 'Nordmann']; tom → ['Regnskap', null]
export function contactName(name?: string): [string, string | null] {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return [DEFAULT_CONTACT_PERSON, null]
  return [parts[0], parts.slice(1).join(' ') || null]
}

export function powerOfficeRows(invoices: InvoicePayload[], s: FileSettings, today = new Date()) {
  const rows: (string | number | null)[][] = [['[Orders]'], COLUMNS]
  const row = (v: Record<string, string | number | null | undefined>) => COLUMNS.map(c => v[c] ?? null)
  // PowerOffice krever OrderNo og OrderDate på hver linje (filbeskrivelsen merker begge som påkrevd,
  // og eksempelfilen deres gjentar datoen på alle linjene i ordren).
  const orderDate = ddmmyyyy(today)
  for (const inv of invoices) {
    rows.push(row({
      OrderNo: inv.doc_no,
      OrderDate: orderDate,
      CustomerNo: Number(inv.customer_no),
      // Finnes ikke kundenummeret i PowerOffice, oppretter importen kunden. Da må navn og land være med,
      // ellers feiler posteringen med «Navnet er ikke spesifisert for kundenummer …».
      ContactName: inv.customer_name || null,
      OrganizationNo: inv.org_no?.replace(/\D/g, '') || null,
      // EHF krever postadresse med postnummer
      MailAddress1: inv.address?.address || null,
      MailPostcode: inv.address?.zip || null,
      MailCity: inv.address?.city || null,
      MailCountry: 'NO',
      ContactPersonFirstName: contactName(inv.contact_person)[0],
      ContactPersonLastName: contactName(inv.contact_person)[1],
      InvoiceDelivery: 3, // 1 = e-post, 2 = utskrift, 3 = EHF (påbudt fra 01.01.2027)
      DepartmentCode: s.departmentCode || null,
    }))
    let sort = 0
    for (const o of inv.orders) {
      const l = orderLines(o, s.lineText)
      rows.push(row({
        OrderNo: inv.doc_no,
        OrderDate: orderDate,
        ProductCode: o.vat_free ? (s.vatFreeProductCode?.trim() || DEFAULT_VAT_FREE_PRODUCT) : (s.productCode.trim() || DEFAULT_PRODUCT),
        ProductName: o.vat_free ? 'Frakt import, momsfri' : 'Frakt',
        ProductType: 2,
        Description: l.price,
        Quantity: 1,
        OrderLineUnitPrice: Number(o.price),
        SortOrder: ++sort,
      }))
      for (const t of l.text) rows.push(row({ OrderNo: inv.doc_no, OrderDate: orderDate, Description: t, SortOrder: ++sort }))
    }
  }
  return rows
}

export const powerOfficeFile = (invoices: InvoicePayload[], s: FileSettings) => xlsx(powerOfficeRows(invoices, s), 'Orders')
