// Invitasjonslenke til kundeportalen: https://…/?invitasjon=<kode>
// Koden tas ut av adressen med en gang og huskes til brukeren er registrert eller logget inn.
const KEY = 'kunde-invitasjon'

function capture() {
  try {
    const u = new URL(location.href)
    const t = u.searchParams.get('invitasjon')
    if (t) {
      localStorage.setItem(KEY, t)
      u.searchParams.delete('invitasjon')
      history.replaceState(null, '', u.pathname + u.search + u.hash)
    }
  } catch { /* localStorage blocked */ }
}
capture()

export const inviteToken = () => { try { return localStorage.getItem(KEY) } catch { return null } }
export const clearInvite = () => { try { localStorage.removeItem(KEY) } catch { /* ignore */ } }
export const inviteUrl = (token: string) => `${location.origin}/?invitasjon=${token}`
