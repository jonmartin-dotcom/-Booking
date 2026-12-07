import { createClient } from '@supabase/supabase-js'

// Settings come from the Cloudflare Worker at runtime (/env.js) or from build-time VITE_ variables.
declare global { interface Window { __ENV?: Record<string, string | undefined> } }
const runtime = (typeof window !== 'undefined' && window.__ENV) || {}
const rawUrl = runtime.VITE_SUPABASE_URL || (import.meta.env.VITE_SUPABASE_URL as string | undefined) || ''
const key = (runtime.VITE_SUPABASE_ANON_KEY || (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || '').trim()

// Accept the URL with or without a trailing /rest/v1/ or slash
const url = rawUrl.trim().replace(/\/+$/, '').replace(/\/(rest|auth|storage)\/v1$/, '')

export const configured = Boolean(url && key)
export const supabase = createClient(url || 'http://localhost', key || 'missing')
