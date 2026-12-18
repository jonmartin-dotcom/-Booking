import { Suspense, lazy, useEffect, useState } from 'react'
import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import { configured, supabase } from './lib/supabase'
import { DataProvider, useData } from './lib/data'
import type { Profile } from './lib/types'
import Login from './pages/Login'
import OrderForm from './pages/OrderForm'
import Orders from './pages/Orders'
import Planning from './pages/Planning'
import Done from './pages/Done'
import Contacts from './pages/Contacts'
import Carriers from './pages/Carriers'
import Users from './pages/Users'
import Invoicing from './pages/Invoicing'
import Edi from './pages/Edi'
import { mayInvoice } from './lib/format'
import DriverApp from './driver/DriverApp'
import { clearInvite, inviteToken } from './lib/invite'
import CustomerApp from './customer/CustomerApp'

// The map library is only loaded when someone opens the route planner
const RoutePlan = lazy(() => import('./pages/RoutePlan'))

export default function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined)
  const [recovery, setRecovery] = useState(false)
  const [profileError, setProfileError] = useState('')

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = supabase.auth.onAuthStateChange((e, s) => { setSession(s); if (e === 'PASSWORD_RECOVERY') setRecovery(true) })
    return () => data.subscription.unsubscribe()
  }, [])

  useEffect(() => {
    if (!session) { setProfile(session === null ? null : undefined); return }
    const load = () => supabase.from('profiles').select('*').eq('id', session.user.id).single()
    load().then(async ({ data, error }) => {
      let p = (data as Profile) ?? null
      // Invitasjonslenke til kundeportalen: en bruker som venter på tilgang kobles til firmaet
      const token = inviteToken()
      if (token && p) {
        if (p.role === 'pending') {
          const { data: ok } = await supabase.rpc('accept_invite', { p_token: token })
          if (ok) p = ((await load()).data as Profile) ?? p
        }
        clearInvite()
      }
      setProfileError(error && error.code !== 'PGRST116' ? `${error.message}${error.code ? ` (${error.code})` : ''}` : '')
      setProfile(p)
    })
  }, [session])

  if (!configured) return <Center><h2>Mangler oppsett</h2><p>Sett VITE_SUPABASE_URL og VITE_SUPABASE_ANON_KEY (se README).</p></Center>
  if (session === undefined) return <div className="spin">Laster…</div>
  if (!session) return <Login />
  if (recovery) return <NewPassword onDone={() => setRecovery(false)} />
  if (profile === undefined) return <div className="spin">Laster…</div>
  if (profileError) {
    return (
      <Center>
        <h2>Kunne ikke hente brukerprofilen</h2>
        <p>Databasen svarte: {profileError}</p>
        <p>Kjør SQL-filene i supabase/migrations i Supabase (se README).</p>
        <button type="button" onClick={() => supabase.auth.signOut()}>Logg ut</button>
      </Center>
    )
  }
  if (profile?.role === 'customer') return <CustomerApp email={session.user.email ?? ''} />
  if (profile?.role === 'driver') return <DriverApp profile={profile} email={session.user.email ?? ''} />
  if (!profile || profile.role === 'pending') {
    return (
      <Center>
        <h2>Venter på tilgang</h2>
        <p>Kontoen {session.user.email} er opprettet. En administrator må gi deg tilgang før du kan bruke bookingsystemet.</p>
        <button type="button" onClick={() => supabase.auth.signOut()}>Logg ut</button>
      </Center>
    )
  }
  return (
    <DataProvider profile={profile}>
      <Shell email={session.user.email ?? ''} />
    </DataProvider>
  )
}

function NewPassword({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('')
  const [msg, setMsg] = useState('')
  return (
    <Center>
      <form onSubmit={async e => {
        e.preventDefault()
        const { error } = await supabase.auth.updateUser({ password: pw })
        if (error) setMsg(error.message); else onDone()
      }}>
        <h2>Velg nytt passord</h2>
        <label htmlFor="npw">Nytt passord</label>
        <input id="npw" type="password" minLength={8} required autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} />
        <p className="msg err">{msg}</p>
        <div className="row"><button className="pri">Lagre passord</button></div>
      </form>
    </Center>
  )
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="center"><div className="sheet">{children}</div></div>
}

function Shell({ email }: { email: string }) {
  const { orders, contacts, carriers, error, profile } = useData()
  return (
    <>
      <header className="app-header">
        <div className="bar-top">
          <div>
            <h1>Transportbooking</h1>
            <p>Book oppdrag, legg ved dokumenter og tildel transportør.</p>
          </div>
          <div className="who"><span>{email}</span><button type="button" onClick={() => supabase.auth.signOut()}>Logg ut</button></div>
        </div>
        <nav>
          <NavLink to="/ny">Ny ordre</NavLink>
          <NavLink to="/ordre">Ordrer <span className="n">{orders.length}</span></NavLink>
          <NavLink to="/planlegging">Planlegging</NavLink>
          <NavLink to="/kontakter">Kontakter <span className="n">{contacts.length}</span></NavLink>
          <NavLink to="/transportorer">Transportører <span className="n">{carriers.length}</span></NavLink>
          {mayInvoice(profile) && <NavLink to="/fakturering">Fakturering</NavLink>}
          <NavLink to="/edi">EDI</NavLink>
          {profile.role === 'admin' && <NavLink to="/brukere">Brukere</NavLink>}
        </nav>
      </header>
      <main>
        {error && <div className="warn" style={{ display: 'block' }}>Kunne ikke hente data: {error}</div>}
        <Routes>
          <Route path="/" element={<Navigate to="/ny" replace />} />
          <Route path="/ny" element={<OrderForm />} />
          <Route path="/ordre/:id" element={<OrderForm />} />
          <Route path="/ordre" element={<Orders />} />
          <Route path="/planlegging" element={<Planning />} />
          <Route path="/planlegging/utfort" element={<Done />} />
          <Route path="/planlegging/ruter" element={<Suspense fallback={<div className="spin">Laster kart…</div>}><RoutePlan /></Suspense>} />
          <Route path="/kontakter" element={<Contacts />} />
          <Route path="/transportorer" element={<Carriers />} />
          <Route path="/fakturering" element={mayInvoice(profile) ? <Invoicing /> : <Navigate to="/ny" replace />} />
          <Route path="/edi" element={<Edi />} />
          <Route path="/brukere" element={profile.role === 'admin' ? <Users /> : <Navigate to="/ny" replace />} />
          <Route path="*" element={<Navigate to="/ny" replace />} />
        </Routes>
      </main>
    </>
  )
}
