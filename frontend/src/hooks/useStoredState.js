import { useState, useEffect } from 'react'

// useState that is kept in localStorage (per browser), so e.g. the dashboard filters survive a reload.
// sanitize(stored) returns a valid value or undefined (then the initial value is used): stored data
// may be from an older version or edited by hand. Storage errors (private mode, quota) are ignored.
export function useStoredState(key, initial, sanitize = v => v) {
  const [value, setValue] = useState(() => {
    try {
      const raw = localStorage.getItem(key)
      if (raw != null) {
        const clean = sanitize(JSON.parse(raw))
        if (clean !== undefined) return clean
      }
    } catch { /* invalid JSON or no storage */ }
    return initial
  })

  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* no storage */ }
  }, [key, value])

  return [value, setValue]
}
