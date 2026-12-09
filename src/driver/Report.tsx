import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { errText } from '../lib/format'
import type { DriverOrder } from '../lib/types'
import { allJobs, discard, enqueue, flush, type Job, type QueuedFile } from './queue'
import { Dialog } from '../ui'

// Shrink phone photos (often 4–8 MB) to max 1600 px JPEG before upload
async function shrink(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) return file
  try {
    const img = await createImageBitmap(file)
    const s = Math.min(1, 1600 / Math.max(img.width, img.height))
    const c = document.createElement('canvas')
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s)
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height)
    const b = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', 0.8))
    return b && b.size < file.size ? b : file
  } catch { return file }
}

// Save to the outbox and try to send right away. Resolves with a message for the driver.
async function send(order: DriverOrder, action: Job['action'], files: Omit<QueuedFile, 'path'>[]) {
  const job = await enqueue(order.id, order.order_no, action, files)
  await flush()
  const left = (await allJobs()).find(j => j.id === job.id)
  if (!left) return ''
  if (left.error) { await discard(job.id); throw new Error(left.error) }
  return ' Ingen nett nå: lagret på telefonen og sendes automatisk når du har dekning.'
}

const stamp = () => new Date().toLocaleString('nb-NO', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(/[^\d]+/g, '-')

function Photos({ files, setFiles }: { files: File[]; setFiles: (f: File[]) => void }) {
  const [previews, setPreviews] = useState<string[]>([])
  useEffect(() => {
    const u = files.map(f => URL.createObjectURL(f)); setPreviews(u)
    return () => u.forEach(URL.revokeObjectURL)
  }, [files])
  return (
    <div className="drv-photos">
      {previews.map((u, i) => (
        <div key={u} className="drv-thumb"><img src={u} alt={`Bilde ${i + 1}`} />
          <button type="button" className="x" aria-label="Fjern bilde" onClick={() => setFiles(files.filter((_, j) => j !== i))}>×</button></div>
      ))}
      <label className="drv-btn drv-add">
        + Ta bilde
        <input type="file" accept="image/*" capture="environment" multiple hidden onChange={e => { if (e.target.files) setFiles([...files, ...Array.from(e.target.files)]); e.target.value = '' }} />
      </label>
    </div>
  )
}

function SignaturePad({ onChange }: { onChange: (has: boolean) => void; }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  useEffect(() => {
    const c = ref.current!
    const r = c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1
    c.width = r.width * dpr; c.height = r.height * dpr
    const g = c.getContext('2d')!
    g.scale(dpr, dpr); g.fillStyle = '#fff'; g.fillRect(0, 0, r.width, r.height)
    g.lineWidth = 2.5; g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#10223a'
  }, [])
  const pos = (e: RPointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const }
  return (
    <div className="drv-sign">
      <canvas ref={ref} aria-label="Signaturfelt"
        onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); drawing.current = true; const g = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); g.beginPath(); g.moveTo(x, y); g.lineTo(x + 0.1, y + 0.1); g.stroke(); onChange(true) }}
        onPointerMove={e => { if (!drawing.current) return; const g = e.currentTarget.getContext('2d')!; const [x, y] = pos(e); g.lineTo(x, y); g.stroke() }}
        onPointerUp={() => { drawing.current = false }} onPointerCancel={() => { drawing.current = false }} />
      <button type="button" className="ghost" onClick={() => { const c = ref.current!; const g = c.getContext('2d')!; g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.restore(); onChange(false) }}>Tøm signatur</button>
    </div>
  )
}

export function PickupSheet({ order, onClose, onDone }: { order: DriverOrder; onClose: () => void; onDone: (extra: string) => void }) {
  const [files, setFiles] = useState<File[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  async function submit() {
    setBusy(true); setErr('')
    try {
      const st = stamp()
      const blobs = await Promise.all(files.map(async (f, i) => ({ blob: await shrink(f), name: `henting-${order.order_no}-${st}-${i + 1}.jpg`, kind: 'photo' as const })))
      onDone(await send(order, { type: 'status', status: 'picked_up', note: note.trim() }, blobs))
    } catch (e) { setErr('Kunne ikke lagre: ' + errText(e)); setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={`Hentet ${order.order_no}`}>
      <p className="drv-mute">Hos {order.sender.company}. Bilde av godset er valgfritt.</p>
      <Photos files={files} setFiles={setFiles} />
      <label htmlFor="pnote">Kommentar (valgfritt)</label>
      <textarea id="pnote" placeholder="F.eks. 1 kolli mangler, skadet emballasje" value={note} onChange={e => setNote(e.target.value)} />
      <p className="msg err">{err}</p>
      <div className="row">
        <button type="button" onClick={onClose}>Avbryt</button>
        <button type="button" className="pri" disabled={busy} onClick={submit}>{busy ? 'Lagrer…' : 'Bekreft henting'}</button>
      </div>
    </Dialog>
  )
}

export function DeliverSheet({ order, onClose, onDone }: { order: DriverOrder; onClose: () => void; onDone: (extra: string) => void }) {
  const [name, setName] = useState('')
  const [signed, setSigned] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  async function submit() {
    if (!signed && !files.length) { setErr('Få signatur fra mottaker, eller ta bilde av godset der det ble satt igjen.'); return }
    if (signed && !name.trim()) { setErr('Skriv navnet til den som signerte.'); return }
    setBusy(true); setErr('')
    try {
      const list: Omit<QueuedFile, 'path'>[] = []
      if (signed) {
        const canvas = document.querySelector<HTMLCanvasElement>('.drv-sign canvas')!
        const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/png'))
        if (blob) list.push({ blob, name: `signatur-${order.order_no}-${name.trim()}.png`, kind: 'pod' })
      }
      const st = stamp()
      for (const [i, f] of files.entries()) list.push({ blob: await shrink(f), name: `levering-${order.order_no}-${st}-${i + 1}.jpg`, kind: 'photo' })
      const text = [name.trim() && `Mottatt av ${name.trim()}`, !signed && 'Levert uten signatur', note.trim()].filter(Boolean).join('. ')
      onDone(await send(order, { type: 'status', status: 'delivered', note: text }, list))
    } catch (e) { setErr('Kunne ikke lagre: ' + errText(e)); setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={`Levert ${order.order_no}`}>
      <p className="drv-mute">Til {order.receiver.company}. La mottaker signere, eller ta bilde hvis ingen er til stede.</p>
      <label htmlFor="rname">Mottakers navn</label>
      <input id="rname" autoComplete="off" value={name} onChange={e => setName(e.target.value)} />
      <label style={{ marginTop: 10 }}>Signatur</label>
      <SignaturePad onChange={setSigned} />
      <label style={{ marginTop: 10 }}>Bilder</label>
      <Photos files={files} setFiles={setFiles} />
      <label htmlFor="dnote">Kommentar (valgfritt)</label>
      <textarea id="dnote" placeholder="F.eks. satt i resepsjonen, skade på 1 kolli" value={note} onChange={e => setNote(e.target.value)} />
      <p className="msg err">{err}</p>
      <div className="row">
        <button type="button" onClick={onClose}>Avbryt</button>
        <button type="button" className="pri" disabled={busy} onClick={submit}>{busy ? 'Lagrer…' : 'Bekreft levering'}</button>
      </div>
    </Dialog>
  )
}

const REASONS = [
  'Ikke hjemme / tok ikke telefonen',
  'Fant ikke frem',
  'Ny leveringsdag avtalt med mottaker',
  'Mottaker nektet å ta imot',
  'Skadet gods',
  'Mangler kolli',
  'Godset var ikke klart for henting',
  'Annet',
]

export function DeviationSheet({ order, onClose, onDone }: { order: DriverOrder; onClose: () => void; onDone: (extra: string) => void }) {
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [date, setDate] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const newDay = reason.startsWith('Ny leveringsdag')
  async function submit() {
    if (!reason) { setErr('Velg hva som skjedde.'); return }
    if (newDay && !date) { setErr('Velg den nye dagen.'); return }
    if (reason === 'Annet' && !note.trim()) { setErr('Skriv kort hva som skjedde.'); return }
    setBusy(true); setErr('')
    try {
      const st = stamp()
      const blobs = await Promise.all(files.map(async (f, i) => ({ blob: await shrink(f), name: `avvik-${order.order_no}-${st}-${i + 1}.jpg`, kind: 'photo' as const })))
      onDone(await send(order, { type: 'deviation', reason, note: note.trim(), newDate: newDay ? date : null }, blobs))
    } catch (e) { setErr('Kunne ikke lagre: ' + errText(e)); setBusy(false) }
  }
  return (
    <Dialog open onClose={onClose} title={`Avvik på ${order.order_no}`}>
      <p className="drv-mute">Kontoret ser avviket med en gang og følger opp. Oppdraget blir liggende hos deg.</p>
      <div className="drv-reasons" role="radiogroup" aria-label="Hva skjedde?">
        {REASONS.map(r => (
          <label key={r} className={'drv-reason' + (reason === r ? ' on' : '')}>
            <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} /> {r}
          </label>
        ))}
      </div>
      {newDay && <><label htmlFor="ndate">Ny leveringsdag</label><input id="ndate" type="date" value={date} onChange={e => setDate(e.target.value)} /></>}
      <label htmlFor="vnote" style={{ marginTop: 10 }}>Kommentar{reason === 'Annet' ? '' : ' (valgfritt)'}</label>
      <textarea id="vnote" placeholder="F.eks. ringte to ganger, la igjen lapp" value={note} onChange={e => setNote(e.target.value)} />
      <label style={{ marginTop: 10 }}>Bilder (valgfritt)</label>
      <Photos files={files} setFiles={setFiles} />
      <p className="msg err">{err}</p>
      <div className="row">
        <button type="button" onClick={onClose}>Avbryt</button>
        <button type="button" className="pri" disabled={busy} onClick={submit}>{busy ? 'Lagrer…' : 'Meld avvik'}</button>
      </div>
    </Dialog>
  )
}
