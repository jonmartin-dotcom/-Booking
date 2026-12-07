// Cloudflare Worker: serves the built site from ./dist, exposes the Supabase settings
// (runtime variables) to the browser at /env.js, and sends invoices to PowerOffice Go at /api/invoice.
import { invoice, invoiceConfig } from './poweroffice.js'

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
    if (url.pathname.startsWith('/api/')) return new Response('Not found', { status: 404 })
    return env.ASSETS.fetch(request)
  },
}
