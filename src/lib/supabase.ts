import { createClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ??
  import.meta.env.VITE_SUPABASE_ANON_KEY

export const supabase = supabaseUrl && supabasePublishableKey
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storage: {
          getItem: (key: string) => {
            const rememberSession = localStorage.getItem('agetip_remember_session') === 'true'
            const selectedStorage = rememberSession ? localStorage : sessionStorage
            return selectedStorage.getItem(key)
          },
          setItem: (key: string, value: string) => {
            const rememberSession = localStorage.getItem('agetip_remember_session') === 'true'
            const selectedStorage = rememberSession ? localStorage : sessionStorage
            selectedStorage.setItem(key, value)
          },
          removeItem: (key: string) => {
            localStorage.removeItem(key)
            sessionStorage.removeItem(key)
          },
        },
      },
    })
  : null
