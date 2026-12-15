import { useCallback, useEffect, useState } from 'react'
import { CopyButton, formatTime, ago } from './format'

const input = 'text-sm px-2 py-1 rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 text-gray-900 dark:text-white'
const NAME_RE = /^[a-z0-9-]{1,32}$/

async function call(token, method, path = '', body) {
  const res = await fetch(`api/alert-hooks${path}`, {
    method,
    headers: { Authorization: `Basic ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-cache',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
  return data
}

export function hookUrl() {
  return `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}api/hooks/alerts`
}

export function curlExample(key) {
  return [
    `curl -fsS -X POST '${hookUrl()}' \\`,
    `  -H 'X-API-Key: ${key}' -H 'Content-Type: application/json' \\`,
    `  -d '{"check":"ssh-hardening","target":"my-server","severity":"high","title":"Root login allowed","report":"# SSH audit\\n\\n- PermitRootLogin yes"}'`,
  ].join('\n')
}

// API keys of the alert webhook: one per security-check skill; the key is shown once.
export default function AlertHookKeys({ token }) {
  const [hooks, setHooks] = useState(null)
  const [error, setError] = useState(null)
  const [name, setName] = useState('')
  const [created, setCreated] = useState(null) // { name, key }
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setHooks((await call(token, 'GET')).hooks)
      setError(null)
    } catch (err) {
      setError(err.message)
    }
  }, [token])

  useEffect(() => { load() }, [load])

  async function create(e) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      setCreated(await call(token, 'POST', '', { name }))
      setName('')
      load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function remove(n) {
    if (!window.confirm(`Delete the key "${n}"? Skills using it get 401 from now on.`)) return
    setBusy(true)
    setError(null)
    try {
      await call(token, 'DELETE', `/${encodeURIComponent(n)}`)
      if (created?.name === n) setCreated(null)
      load()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const nameOk = NAME_RE.test(name)
  return (
    <section id="security-settings-hooks" className="space-y-2">
      <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Alert webhook</h3>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Security-check skills report findings with a Markdown report to <code>POST {hookUrl()}</code> (key in the
        header <code>X-API-Key</code>). One key per skill – its name is shown as the source of the alert.
        The same check + target updates the open alert; <code>{'"status":"ok"'}</code> resolves it.
      </p>

      {hooks && hooks.length > 0 && (
        <div id="security-settings-hooks-list" className="text-sm">
          {hooks.map(h => (
            <div key={h.name} className="flex flex-wrap items-center gap-2 py-1.5 border-b border-gray-100 dark:border-gray-700/60">
              <span className="w-44 font-mono text-xs text-gray-800 dark:text-gray-200">{h.name}</span>
              <span className="flex-1 min-w-[10rem] text-xs text-gray-500">
                created {formatTime(h.createdAt, { seconds: false })} · {h.lastUsedAt ? `last used ${ago(h.lastUsedAt)}` : 'never used'}
              </span>
              <button type="button" aria-label={`Delete key ${h.name}`} disabled={busy} onClick={() => remove(h.name)}
                className="text-xs px-2 py-1 rounded border border-red-300 dark:border-red-700 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50">
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
      {hooks && hooks.length === 0 && <p className="text-xs text-gray-400">No keys yet.</p>}

      <form id="security-settings-hooks-form" onSubmit={create} className="flex flex-wrap items-center gap-2 pt-1">
        <input id="security-settings-hooks-name-input" aria-label="Key name" value={name} onChange={e => setName(e.target.value.toLowerCase())}
          placeholder="name, e.g. ssh-audit" maxLength={32} className={`${input} w-56`} />
        <button id="security-settings-hooks-create-btn" type="submit" disabled={busy || !nameOk}
          className="text-sm px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
          Create key
        </button>
        {name && !nameOk && <span className="text-xs text-gray-400">a-z, 0-9 and -, up to 32 characters</span>}
      </form>

      {created && (
        <div id="security-settings-hooks-created" className="rounded-lg bg-yellow-50 dark:bg-yellow-950/30 px-3 py-2 space-y-2">
          <p className="text-xs text-yellow-900 dark:text-yellow-100">
            Key <strong>{created.name}</strong> – copy it now, it is not shown again:
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code id="security-settings-hooks-key" className="text-xs break-all bg-white dark:bg-gray-900 rounded px-2 py-1">{created.key}</code>
            <CopyButton id="security-settings-hooks-copy-key-btn" text={created.key} label="Copy key" />
            <CopyButton id="security-settings-hooks-copy-curl-btn" text={curlExample(created.key)} label="Copy curl example" />
            <button id="security-settings-hooks-done-btn" type="button" onClick={() => setCreated(null)} className="text-xs text-gray-500">Done</button>
          </div>
        </div>
      )}
      {error && <p id="security-settings-hooks-error" className="text-xs text-red-600 dark:text-red-400">{error}</p>}
    </section>
  )
}
