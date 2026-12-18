// Cloudflare Worker: serves the built site from ./dist, exposes the Supabase settings
// (runtime variables) to the browser at /env.js, sends invoices to Unimicro at /api/invoice and
// receives transport orders on EDI (IFTMIN) at /api/edi and by e-mail (Cloudflare Email Routing).
import { invoice, invoiceConfig } from './unimicro.js'
import { ediEmail, ediHttp } from './edi.js'

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === '/env.js') {
      const cfg = {
        VITE_SUPABASE_URL: env.VITE_SUPABASE_URL || '',
        VITE_SUPABASE_ANON_KEY: env.VITE_SUPABASE_ANON_KEY || '',
      }
      return new Response(`window.__ENV=${JSON.stringify(cfg).replace(/</g, '\\u003c')};`, {
        headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    if (url.pathname === '/api/invoice' && request.method === 'POST') return invoice(request, env)
    if (url.pathname === '/api/invoice/config' && request.method === 'GET') return invoiceConfig(request, env)
    if (url.pathname === '/api/edi' && request.method === 'POST') return ediHttp(request, env)
    if (url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 })
    return env.ASSETS.fetch(request)
  },
  async email(message, env) {
    return ediEmail(message, env)
  },
}
