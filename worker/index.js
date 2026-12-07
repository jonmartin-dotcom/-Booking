// Cloudflare Worker: serves the built site from ./dist and exposes the
// Supabase settings (runtime variables) to the browser at /env.js.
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
    return env.ASSETS.fetch(request)
  },
}
