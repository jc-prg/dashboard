import { useState, useEffect, useCallback, useRef } from 'react'

export const POLL_MS = 5000

async function get(path, token) {
  const res = await fetch(path, { headers: { Authorization: `Basic ${token}` }, cache: 'no-cache' })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

// Security view data (P1: raw proxy log + fail2ban status), polled while the view is open.
// The backend answers {available:false} when seclog is down or not configured.
export function useSecurity(token, { minStatus = 0, limit = 200 } = {}) {
  const [state, setState] = useState({ loading: true, available: true, reason: null, error: null, stats: null, entries: [], f2b: null })
  const active = useRef(true)

  const load = useCallback(async () => {
    try {
      const [stats, raw, f2b] = await Promise.all([
        get('api/security/stats', token),
        get(`api/security/raw/proxy?limit=${limit}&min_status=${minStatus}`, token),
        get('api/security/f2b', token),
      ])
      if (!active.current) return
      const down = [stats, raw, f2b].find(r => r.available === false)
      setState({
        loading: false,
        available: !down,
        reason: down?.reason || null,
        error: null,
        stats: down ? null : stats,
        entries: down ? [] : raw.entries || [],
        f2b: down ? null : f2b,
      })
    } catch (err) {
      if (active.current) setState(s => ({ ...s, loading: false, error: err.message }))
    }
  }, [token, minStatus, limit])

  useEffect(() => {
    active.current = true
    load()
    const id = setInterval(load, POLL_MS)
    return () => { active.current = false; clearInterval(id) }
  }, [load])

  return { ...state, refresh: load }
}
