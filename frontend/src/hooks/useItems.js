import { useState, useEffect, useCallback, useRef } from 'react'

const POLL_INTERVAL_MS = 30_000
const BOOST_INTERVAL_MS = 5_000
const BOOST_DURATION_MS = 3 * 60 * 1000
const POST_SAVE_CHECK_DELAY_MS = 20_000
const ACTION_POLL_INTERVAL_MS = 2_000
const ACTION_MAX_POLL_ERRORS = 5

export function useItems(token, onUnauthorized, isOnline = true, onTwoFactorRequired) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [icons, setIcons] = useState({})

  const authHeader = { Authorization: `Basic ${token}` }
  const boostIntervalRef = useRef(null)
  const boostTimeoutRef = useRef(null)
  const postSaveTimeoutsRef = useRef(new Map())

  // Fetch all items from cache — single fast request, used for regular 30s poll
  const fetchItems = useCallback(async () => {
    if (!isOnline) return
    try {
      const res = await fetch('api/items', { headers: authHeader })
      if (res.status === 401) { onUnauthorized?.(); return }
      if (res.status === 403) { onTwoFactorRequired?.(); return }
      if (!res.ok) throw new Error(`Server error ${res.status}`)
      setItems(await res.json())
      setError(null)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [token, isOnline]) // eslint-disable-line react-hooks/exhaustive-deps

  // Trigger a live healthcheck for one item and patch it into state
  const liveCheckItem = useCallback(async (id) => {
    if (!isOnline) return
    try {
      const res = await fetch(`api/items/${id}/check`, { method: 'POST', headers: authHeader })
      if (res.status === 401) { onUnauthorized?.(); return }
      if (res.status === 403) { onTwoFactorRequired?.(); return }
      if (!res.ok) return
      const fresh = await res.json()
      setItems(prev => prev.map(i => i.id === id ? fresh : i))
    } catch {
      // ignore — stale status remains visible
    }
  }, [token, isOnline]) // eslint-disable-line react-hooks/exhaustive-deps

  // Manual refresh: show cached list immediately, then live-check all in parallel
  const refresh = useCallback(async () => {
    if (!isOnline) return
    try {
      const res = await fetch('api/items', { headers: authHeader })
      if (res.status === 401) { onUnauthorized?.(); return }
      if (res.status === 403) { onTwoFactorRequired?.(); return }
      if (!res.ok) return
      const data = await res.json()
      setItems(data)
      setError(null)
      data.forEach(item => liveCheckItem(item.id))
    } catch (err) {
      setError(err.message)
    }
  }, [liveCheckItem, isOnline]) // eslint-disable-line react-hooks/exhaustive-deps

  function startBoostPolling(id) {
    clearInterval(boostIntervalRef.current)
    clearTimeout(boostTimeoutRef.current)
    boostIntervalRef.current = setInterval(() => liveCheckItem(id), BOOST_INTERVAL_MS)
    boostTimeoutRef.current = setTimeout(() => {
      clearInterval(boostIntervalRef.current)
      boostIntervalRef.current = null
    }, BOOST_DURATION_MS)
  }

  // Re-check an item's status once its (possibly changed) settings have taken effect
  function schedulePostSaveCheck(id) {
    const timeouts = postSaveTimeoutsRef.current
    clearTimeout(timeouts.get(id))
    timeouts.set(id, setTimeout(() => {
      timeouts.delete(id)
      liveCheckItem(id)
    }, POST_SAVE_CHECK_DELAY_MS))
  }

  useEffect(() => {
    if (!isOnline) { setError(null); return }
    fetchItems()
    const id = setInterval(fetchItems, POLL_INTERVAL_MS)
    return () => {
      clearInterval(id)
      clearInterval(boostIntervalRef.current)
      clearTimeout(boostTimeoutRef.current)
    }
  }, [fetchItems, isOnline])

  useEffect(() => {
    const timeouts = postSaveTimeoutsRef.current
    return () => {
      timeouts.forEach(clearTimeout)
      timeouts.clear()
    }
  }, [])

  // App icons / favicons — refetched only when the set of item URLs or uploaded icons changes
  const iconKey = items.map(i => `${i.id}=${i.url ?? ''}#${i.iconImageId ?? ''}`).join('|')
  useEffect(() => {
    if (!isOnline || !iconKey) return
    let cancelled = false
    fetch('api/items/icons', { headers: authHeader, cache: 'no-cache' })
      .then(res => (res.ok ? res.json() : null))
      .then(data => { if (data && !cancelled) setIcons(data) })
      .catch(() => { /* icons are optional */ })
    return () => { cancelled = true }
  }, [iconKey, token, isOnline]) // eslint-disable-line react-hooks/exhaustive-deps

  // ─── Remote actions (SSH) ────────────────────────────────────────────────

  // The backend runs actions as background jobs (start/stop can take minutes):
  // the POST returns 202 with a jobId, then we poll until the job has finished.
  async function runJob(startUrl, id, onAccepted) {
    const res = await fetch(startUrl, {
      method: 'POST',
      headers: authHeader,
    })
    if (res.status === 401) { onUnauthorized?.(); throw new Error('Unauthorized') }
    if (res.status === 403) { onTwoFactorRequired?.(); throw new Error('2FA required') }
    let data = await res.json()
    if (!res.ok || data.success === false) throw new Error(data.error || `Action failed (${res.status})`)
    onAccepted?.()

    let pollErrors = 0
    while (data.status === 'running') {
      await new Promise(resolve => setTimeout(resolve, ACTION_POLL_INTERVAL_MS))
      try {
        const pollRes = await fetch(`api/items/${id}/action-jobs/${data.jobId}`, { headers: authHeader })
        if (pollRes.status === 401) { onUnauthorized?.(); throw new Error('Unauthorized') }
        if (pollRes.status === 403) { onTwoFactorRequired?.(); throw new Error('2FA required') }
        if (pollRes.status === 404) throw new Error('Action status lost (backend restarted?)')
        if (!pollRes.ok) throw new Error(`Status check failed (${pollRes.status})`)
        data = await pollRes.json()
        pollErrors = 0
      } catch (err) {
        // Tolerate brief network hiccups while the action keeps running on the server
        if (err instanceof TypeError && ++pollErrors < ACTION_MAX_POLL_ERRORS) continue
        throw err
      }
    }

    if (data.success === false) throw new Error(data.error || 'Action failed')
    return data
  }

  function triggerAction(id, action) {
    return runJob(`api/items/${id}/action/${action}`, id, () => startBoostPolling(id))
  }

  // Zigbee power switch of a gateway item; state 'on' | 'off'. Refreshes all items afterwards,
  // so the gateway card and the linked server card show the new state.
  async function setSwitch(gatewayId, device, state) {
    try {
      return await runJob(`api/items/${gatewayId}/switches/${encodeURIComponent(device)}/${state}`, gatewayId)
    } finally {
      fetchItems()
    }
  }

  // ─── CRUD helpers ────────────────────────────────────────────────────────

  async function apiWrite(url, method, body) {
    const res = await fetch(url, {
      method,
      headers: { ...authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 401) { onUnauthorized?.(); throw new Error('Unauthorized') }
    if (res.status === 403) { onTwoFactorRequired?.(); throw new Error('2FA required') }
    const data = await res.json()
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`)
      err.fields = data.fields
      throw err
    }
    return data
  }

  async function createItem(body) {
    const item = await apiWrite('api/items', 'POST', body)
    await fetchItems()
    schedulePostSaveCheck(item.id)
    return item
  }

  async function updateItem(id, body) {
    const item = await apiWrite(`api/items/${id}`, 'PUT', body)
    await fetchItems()
    schedulePostSaveCheck(item.id ?? id)
    return item
  }

  // Reload one item's app icon / favicon now, bypassing the backend cache → { icon, found }
  async function reloadIcon(id) {
    const res = await fetch(`api/items/${id}/icon/reload`, { method: 'POST', headers: authHeader })
    if (res.status === 401) { onUnauthorized?.(); throw new Error('Unauthorized') }
    if (res.status === 403) { onTwoFactorRequired?.(); throw new Error('Two-factor authentication required') }
    if (!res.ok) throw new Error(`Server error ${res.status}`)
    const result = await res.json()
    setIcons(prev => {
      const next = { ...prev }
      if (result.icon) next[id] = result.icon
      else delete next[id]
      return next
    })
    return result
  }

  async function deleteItem(id) {
    await apiWrite(`api/items/${id}`, 'DELETE')
    await fetchItems()
  }

  // ─── Export / Import ─────────────────────────────────────────────────────

  async function exportConfig() {
    const res = await fetch('api/items/export', { headers: authHeader })
    if (res.status === 401) { onUnauthorized?.(); throw new Error('Unauthorized') }
    if (res.status === 403) { onTwoFactorRequired?.(); throw new Error('2FA required') }
    if (!res.ok) throw new Error(`Export failed: HTTP ${res.status}`)
    const data = await res.json()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'dashboard-config.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  async function importConfig(jsonData) {
    const res = await fetch('api/items/import', {
      method: 'POST',
      headers: { ...authHeader, 'Content-Type': 'application/json', 'X-Confirm': 'import' },
      body: JSON.stringify(jsonData),
    })
    if (res.status === 401) { onUnauthorized?.(); throw new Error('Unauthorized') }
    if (res.status === 403) { onTwoFactorRequired?.(); throw new Error('2FA required') }
    const data = await res.json()
    if (!res.ok) {
      const err = new Error(data.error || `HTTP ${res.status}`)
      err.fields = data.fields
      throw err
    }
    await fetchItems()
  }

  return { items, icons, loading, error, refresh, triggerAction, setSwitch, createItem, updateItem, deleteItem, reloadIcon, exportConfig, importConfig }
}
