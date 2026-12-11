export type Party = {
  company: string; address: string; zip: string; city: string; country: string
  contact_person: string; phone: string; email: string; reference: string
}

export type Contact = Party & {
  id: string; org_no: string; customer_no: string; invoice_email: string; invoice_address: string
  invoice_zip: string; invoice_city: string; invoice_ref: string; payment_days: number | null; notes: string
}

export type Carrier = {
  id: string; name: string; contact_person: string; phone: string; email: string; org_no: string; notes: string
}

export type Colli = {
  id?: string; qty: number | string; description: string; volume_m3: number | string; weight_kg: number | string
  length_cm?: number | string | null; width_cm?: number | string | null; height_cm?: number | string | null
}

export type Doc = {
  id: string; order_id: string; name: string; storage_path: string; size_bytes: number; content_type: string; created_at: string
}

export type Status = 'booked' | 'assigned' | 'picked_up' | 'delivered' | 'ready_to_invoice' | 'invoiced' | 'cancelled'

export type Order = {
  driver_id?: string | null; deviation?: string; deviation_at?: string | null
  id: string; order_no: string; status: Status; sender: Party; receiver: Party
  sender_contact_id: string | null; receiver_contact_id: string | null; bill_to: 'sender' | 'receiver' | 'payer'
  payer_contact_id?: string | null
  pickup_date: string | null; delivery_date: string | null; promised_date: string | null
  carrier_id: string | null; price_customer: number | null; price_carrier: number | null; notes: string
  invoice_id?: string | null; invoiced_at?: string | null; vat_free?: boolean; invoice_text?: string; customer_id?: string | null
  created_at: string; updated_at: string; order_colli?: Colli[]
}

export type Profile = {
  id: string; full_name: string; email: string; role: 'admin' | 'broker' | 'driver' | 'customer' | 'pending'
  carrier_id: string | null; can_invoice?: boolean; contact_id?: string | null
}

export type Invoice = {
  id: string; kind: 'combined' | 'single'; customer_contact_id: string | null; customer_no: string; customer_name: string
  amount: number; status: 'pending' | 'exported' | 'created' | 'invoiced' | 'sent' | 'failed'; invoice_no: string | null; error: string; created_at: string
}

export type DriverDoc = { id: string; name: string; storage_path: string; kind: 'document' | 'pod' | 'photo'; content_type: string; size_bytes: number; created_at: string }

export type DriverOrder = {
  id: string; order_no: string; status: Status; sender: Party; receiver: Party
  pickup_date: string | null; delivery_date: string | null; promised_date: string | null; notes: string; updated_at: string
  colli: Colli[]; documents: DriverDoc[]; picked_up_at: string | null; delivered_at: string | null
  deviation: string; deviation_at: string | null; pending?: boolean
}

// Kundeportalen: kundens firma og egne ordrer (uten priser, transportør og sjåfør)
export type CustomerAccount = Party & { id: string }

export type CustomerOrder = {
  id: string; order_no: string; status: Status; sender: Party; receiver: Party
  pickup_date: string | null; delivery_date: string | null; promised_date: string | null; notes: string
  created_at: string; updated_at: string; mine: boolean
  colli: Colli[]; documents: DriverDoc[]; history: { status: Status; at: string }[]
}
