// Outbox for the driver app: Hentet / Levert / avvik with their photos and signature are saved
// on the phone first (IndexedDB) and sent from there. If the network drops, they stay saved and
// are sent when the phone is back online, so a proof of delivery is never lost.
import { supabase } from '../lib/supabase'
import { errText } from '../lib/format'

export type QueuedFile = { blob: Blob; name: string; kind: 'pod' | 'photo'; path: string; done?: boolean }
export type Job = {
  id: string
  orderId: string
  orderNo: string
  createdAt: string
  action:
    | { type: 'status'; status: 'assigned' | 'picked_up' | 'delivered'; note: string }
    | { type: 'deviation'; reason: string; note: string; newDate: string | null }
  files: QueuedFile[]
  error?: string
}

const DB = 'driver-outbox', STORE = 'jobs'
function db(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1)
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' })
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db()
  return new Promise((res, rej) => {
    const t = d.transaction(STORE, mode)
    const r = fn(t.objectStore(STORE))
    t.oncomplete = () => res(r.result)
    t.onerror = () => rej(t.error)
  })
}
const put = (j: Job) => tx('readwrite', s => s.put(j))
const del = (id: string) => tx('readwrite', s => s.delete(id))
export const allJobs = async () => ((await tx('readonly', s => s.getAll())) as Job[]).sort((a, b) => a.createdAt.localeCompare(b.createdAt))

const listeners = new Set<() => void>()
export const onQueueChange = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
const notify = () => listeners.forEach(f => f())

export const safeName = (s: string) => s.replace(/[^\w.\-]+/g, '_')

export async function enqueue(orderId: string, orderNo: string, action: Job['action'], files: Omit<QueuedFile, 'path'>[]) {
  const id = crypto.randomUUID()
  const job: Job = {
    id, orderId, orderNo, action, createdAt: new Date().toISOString(),
    files: files.map((f, i) => ({ ...f, path: `${orderId}/${id}-${i}-${safeName(f.name)}` })),
  }
  await put(job)
  notify()
  return job
}

const isNetwork = (e: unknown) => !navigator.onLine || /fetch|network|load failed|timed? ?out|offline/i.test(errText(e))

let running: Promise<void> | null = null
// Send everything in the outbox, oldest first. Stops at the first network failure and keeps the rest.
export function flush(): Promise<void> {
  if (running) return running
  running = (async () => {
    try {
      for (const job of await allJobs()) {
        if (job.error) continue
        try {
          for (const f of job.files) {
            if (f.done) continue
            const up = await supabase.storage.from('documents').upload(f.path, f.blob, { contentType: f.blob.type || 'application/octet-stream' })
            if (up.error && !/exists|duplicate/i.test(up.error.message)) throw up.error
            const { error } = await supabase.rpc('driver_add_document', { p_order_id: job.orderId, p_name: f.name, p_path: f.path, p_size: f.blob.size, p_content_type: f.blob.type, p_kind: f.kind })
            if (error && !/duplicate|unique/i.test(error.message)) throw error
            f.done = true
            await put(job)
          }
          const a = job.action
          const { error } = a.type === 'status'
            ? await supabase.rpc('driver_set_status', { p_order_id: job.orderId, p_status: a.status, p_note: a.note })
            : await supabase.rpc('driver_report_deviation', { p_order_id: job.orderId, p_reason: a.reason, p_note: a.note, p_new_date: a.newDate })
          if (error) throw error
          await del(job.id)
        } catch (e) {
          if (isNetwork(e)) break
          job.error = errText(e)
          await put(job)
        }
        notify()
      }
    } finally {
      running = null
      notify()
    }
  })()
  return running
}

export async function discard(id: string) { await del(id); notify() }

let started = false
export function startAutoFlush() {
  if (started) return
  started = true
  window.addEventListener('online', () => { flush() })
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush() })
  setInterval(() => { if (navigator.onLine) flush() }, 30000)
  flush()
}
