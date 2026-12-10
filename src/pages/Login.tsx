import { useEffect, useState, type FormEvent } from 'react'
import { supabase } from '../lib/supabase'
import { clearInvite, inviteToken } from '../lib/invite'

export default function Login() {
  const [mode, setMode] = useState<'in' | 'up' | 'reset'>('in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [msg, setMsg] = useState<{ t: string; ok?: boolean }>({ t: '' })
  const [busy, setBusy] = useState(false)
  // Invitasjon fra kontoret: vis firmanavnet og start på «Opprett konto»
  const [invite] = useState(inviteToken)
  const [company, setCompany] = useState<string | null>(null)
  useEffect(() => {
    if (!invite) return
    supabase.rpc('invite_info', { p_token: invite }).then(({ data, error }) => {
      if (error) return
      if (data) { setCompany(data as string); setMode('up') }
      else { clearInvite(); setMsg({ t: 'Invitasjonslenken er ikke lenger gyldig. Ta kontakt med oss for en ny lenke.' }) }
    })
  }, [invite])

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true); setMsg({ t: '' })
    if (mode === 'in') {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) setMsg({ t: error.message === 'Invalid login credentials' ? 'Feil e-post eller passord.' : error.message })
    } else if (mode === 'up') {
      const { data, error } = await supabase.auth.signUp({ email, password, options: { data: company && invite ? { full_name: name, invite } : { full_name: name }, emailRedirectTo: location.origin } })
      if (error) setMsg({ t: error.message })
      else if (!data.session) setMsg({ t: 'Sjekk e-posten din for å bekrefte kontoen.', ok: true })
    } else {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.origin })
      setMsg(error ? { t: error.message } : { t: 'Hvis kontoen finnes, har vi sendt en lenke på e-post.', ok: true })
    }
    setBusy(false)
  }

  return (
    <div className="center">
      <form className="sheet" onSubmit={submit}>
        <h2>{mode === 'in' ? 'Logg inn' : mode === 'up' ? 'Opprett konto' : 'Glemt passord'}</h2>
        {company && <p className="note">Du er invitert til kundeportalen for <strong>{company}</strong>. {mode === 'up' ? 'Opprett en bruker med din e-post, så er du koblet til firmaet.' : 'Logg inn, så kobles brukeren din til firmaet.'}</p>}
        <div className="grid">
          {mode === 'up' && <div className="c6"><label htmlFor="name">Navn</label><input id="name" value={name} onChange={e => setName(e.target.value)} /></div>}
          <div className="c6"><label htmlFor="email">E-post</label><input id="email" type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} /></div>
          {mode !== 'reset' && <div className="c6"><label htmlFor="pw">Passord</label><input id="pw" type="password" autoComplete={mode === 'in' ? 'current-password' : 'new-password'} required minLength={8} value={password} onChange={e => setPassword(e.target.value)} /></div>}
        </div>
        <p className={'msg ' + (msg.ok ? 'good' : 'err')}>{msg.t}</p>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span>
            {mode !== 'in' && <button type="button" className="ghost" onClick={() => setMode('in')}>Logg inn</button>}
            {mode !== 'up' && <button type="button" className="ghost" onClick={() => setMode('up')}>Opprett konto</button>}
            {mode === 'in' && <button type="button" className="ghost" onClick={() => setMode('reset')}>Glemt passord</button>}
          </span>
          <button className="pri" disabled={busy}>{mode === 'in' ? 'Logg inn' : mode === 'up' ? 'Opprett konto' : 'Send lenke'}</button>
        </div>
      </form>
    </div>
  )
}
