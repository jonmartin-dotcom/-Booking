import { createClient } from '@supabase/supabase-js'

// Settings come from the Cloudflare Worker at runtime (/env.js) or from build-time VITE_ variables.
declare global { interface Window { __ENV?: Record<string, string | undefined> } }
// Defaults: the production Supabase project. The publishable key is meant to be public (it is
// sent to every browser anyway); data is protected by row level security in the database.
const DEFAULT_URL = 'https://bwgvagldfnfsritmmbzh.supabase.co'
const DEFAULT_KEY = 'sb_publishable_s69OuM-3dx3J8xLWpC1NhA_LRRbvW31'
const runtime = (typeof window !== 'undefined' && window.__ENV) || {}
const rawUrl = runtime.VITE_SUPABASE_URL || (import.meta.env.VITE_SUPABASE_URL as string | undefined) || DEFAULT_URL
const key = (runtime.VITE_SUPABASE_ANON_KEY || (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || DEFAULT_KEY).trim()

// Accept the URL with or without a trailing /rest/v1/ or slash
const url = rawUrl.trim().replace(/\/+$/, '').replace(/\/(rest|auth|storage)\/v1$/, '')

export const configured = Boolean(url && key)
export const supabase = createClient(url || 'http://localhost', key || 'missing')
