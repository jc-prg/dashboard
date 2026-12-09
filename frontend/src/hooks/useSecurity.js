import { useState, useEffect, useCallback, useRef } from 'react'

// Data of the Security view (proxied by the backend to seclog). The backend answers GETs with
// {available:false} when seclog is down or not configured.

export async function securityGet(token, path) {
  const res = await fetch(`api/security${path}`, { headers: { Authorization: `Basic ${token}` }, cache: 'no-cache' })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status })
  return body
}

export async function securityPost(token, path, data = {}, method = 'POST') {
  const res = await fetch(`api/security${path}`, {
    method,
    headers: { Authorization: `Basic ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { status: res.status, fields: body.fields })
  return body
}

export const securityPut = (token, path, data) => securityPost(token, path, data, 'PUT')

// GET with optional polling. path === null: nothing is loaded.
export function useSecurityGet(token, path, { interval = 0 } = {}) {
  const [state, setState] = useState({ data: null, error: null, loading: path !== null })
  const current = useRef(path)
  current.current = path

  const load = useCallback(async () => {
    if (path === null) return
    try {
      const data = await securityGet(token, path)
      if (current.current === path) setState({ data, error: null, loading: false })
    } catch (err) {
      if (current.current === path) setState(s => ({ ...s, error: err.message, loading: false }))
    }
  }, [token, path])

  useEffect(() => {
    setState(s => ({ ...s, loading: path !== null }))
    load()
    if (!interval || path === null) return undefined
    const id = setInterval(load, interval)
    return () => clearInterval(id)
  }, [load, interval, path])

  return { ...state, unavailable: state.data?.available === false ? (state.data.reason || 'seclog not reachable') : null, reload: load }
}
