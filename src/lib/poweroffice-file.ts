// Importfil for PowerOffice Go (Standardimport → ordreimport), .xlsx.
// Format: cellen A1 er "[Orders]", rad 2 er kolonnenavnene. For hver faktura kommer først en hoderad
// med OrderNo, OrderDate, CustomerNo og DepartmentCode, så én linje per oppdrag med samme OrderNo.
import type { Party } from './types'
import { xlsx } from './xlsx'

export type InvoiceOrder = {
  order_no: string; pickup_date: string | null; delivery_date: string | null
  sender: Partial<Party>; receiver: Partial<Party>; price: number; colli: number; weight: number
}
export type InvoicePayload = {
  id: string; kind: 'combined' | 'single'; doc_no: number; customer_no: string; customer_name: string; amount: number
  orders: InvoiceOrder[]
}
export type FileSettings = { productCode: string; departmentCode: string }

const COLUMNS = ['OrderNo', 'OrderDate', 'CustomerNo', 'DepartmentCode', 'Reference', 'ProductCode', 'Description', 'Quantity', 'OrderLineUnitPrice', 'SortOrder']

const ddmmyyyy = (d: Date) => `${String(d.getDate()).padStart(2, '0')}${String(d.getMonth() + 1).padStart(2, '0')}${d.getFullYear()}`
const date = (d: string | null) => (d ? d.split('-').reverse().join('.') : '')
const place = (p: Partial<Party>) => [p?.company, p?.city].filter(Boolean).join(', ')
const n = (v: number) => new Intl.NumberFormat('nb-NO', { maximumFractionDigits: 1 }).format(Number(v) || 0)

// One line per order, e.g. "TO-1004 03.12.2026: Firma AS, Oslo → Kunde AS, Bergen (3 kolli, 120 kg)"
export function lineText(o: InvoiceOrder) {
  const when = date(o.pickup_date || o.delivery_date)
  const goods = Number(o.colli) ? ` (${n(o.colli)} kolli${Number(o.weight) ? ', ' + n(o.weight) + ' kg' : ''})` : ''
  const refs = [o.sender?.reference, o.receiver?.reference].filter(Boolean)
  const ref = refs.length ? `. Ref: ${refs.join(' / ')}` : ''
  return `${o.order_no}${when ? ' ' + when : ''}: ${place(o.sender)} → ${place(o.receiver)}${goods}${ref}`.slice(0, 250)
}

export function powerOfficeRows(invoices: InvoicePayload[], s: FileSettings, today = new Date()) {
  const rows: (string | number | null)[][] = [['[Orders]'], COLUMNS]
  const row = (v: Record<string, string | number | null | undefined>) => COLUMNS.map(c => v[c] ?? null)
  for (const inv of invoices) {
    rows.push(row({
      OrderNo: inv.doc_no,
      OrderDate: ddmmyyyy(today),
      CustomerNo: Number(inv.customer_no),
      DepartmentCode: s.departmentCode || null,
      Reference: inv.orders.length === 1 ? inv.orders[0].order_no : null,
    }))
    inv.orders.forEach((o, i) => rows.push(row({
      OrderNo: inv.doc_no,
      ProductCode: s.productCode || null,
      Description: lineText(o),
      Quantity: 1,
      OrderLineUnitPrice: Number(o.price),
      SortOrder: i + 1,
    })))
  }
  return rows
}

export const powerOfficeFile = (invoices: InvoicePayload[], s: FileSettings) => xlsx(powerOfficeRows(invoices, s), 'Orders')
