import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from './supabase'
import type { Carrier, Contact, Order, Profile } from './types'
import { errText } from './format'

type Data = {
  orders: Order[]
  contacts: Contact[]
  carriers: Carrier[]
  drivers: Profile[]
  loading: boolean
  error: string
  refresh: () => Promise<void>
  profile: Profile
}

const Ctx = createContext<Data | null>(null)

export function DataProvider({ profile, children }: { profile: Profile; children: ReactNode }) {
  const [orders, setOrders] = useState<Order[]>([])
  const [contacts, setContacts] = useState<Contact[]>([])
  const [carriers, setCarriers] = useState<Carrier[]>([])
  const [drivers, setDrivers] = useState<Profile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const refresh = useCallback(async () => {
    const [o, c, k, d] = await Promise.all([
      supabase.from('orders').select('*, order_colli(*)').order('created_at', { ascending: false }).limit(2000),
      supabase.from('contacts').select('*').order('company'),
      supabase.from('carriers').select('*').order('name'),
      supabase.from('profiles').select('*').eq('role', 'driver').order('full_name'),
    ])
    const err = o.error || c.error || k.error
    setError(err ? errText(err) : '')
    if (!o.error) setOrders((o.data as Order[]).map(x => ({ ...x, order_colli: [...(x.order_colli || [])].sort((a, b) => ((a as { position?: number }).position ?? 0) - ((b as { position?: number }).position ?? 0)) })))
    if (!c.error) setContacts(c.data as Contact[])
    if (!k.error) setCarriers(k.data as Carrier[])
    if (!d.error) setDrivers(d.data as Profile[])
    setLoading(false)
  }, [])

  useEffect(() => {
    refresh()
    const onFocus = () => { if (document.visibilityState === 'visible') refresh() }
    document.addEventListener('visibilitychange', onFocus)
    const t = setInterval(onFocus, 20000)
    // Live updates when a driver (or a colleague) changes an order. Polling above is the fallback.
    let timer: ReturnType<typeof setTimeout> | undefined
    const soon = () => { clearTimeout(timer); timer = setTimeout(refresh, 300) }
    const ch = supabase.channel('office-orders')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_documents' }, soon)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'order_events' }, soon)
      .subscribe()
    return () => { document.removeEventListener('visibilitychange', onFocus); clearInterval(t); clearTimeout(timer); supabase.removeChannel(ch) }
  }, [refresh])

  return <Ctx.Provider value={{ orders, contacts, carriers, drivers, loading, error, refresh, profile }}>{children}</Ctx.Provider>
}

export function useData() {
  const d = useContext(Ctx)
  if (!d) throw new Error('useData outside DataProvider')
  return d
}
