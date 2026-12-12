import { useState, useEffect } from 'react'
import { CopyButton } from './security/format'

const SMALL_BUTTON = 'text-xs px-2 py-1 rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40'

// Absolute URL of a hook endpoint, also when the dashboard runs under a sub path
export function hookUrl(itemId, suffix = '') {
  return new URL(`api/hooks/switch/${encodeURIComponent(itemId)}${suffix}`, window.location.href).toString()
}

function UrlRow({ id, label, method, url }) {
  return (
    <div className="flex items-center gap-2 min-w-0">
      <span className="text-[11px] text-gray-500 dark:text-gray-400 w-16 shrink-0">{label}</span>
      <span className="text-[10px] font-semibold text-gray-500 dark:text-gray-400 w-9 shrink-0">{method}</span>
      <code className="flex-1 min-w-0 truncate text-[11px] font-mono text-gray-800 dark:text-gray-200" title={url}>{url}</code>
      <CopyButton id={id} text={url} />
    </div>
  )
}

// Webhook of the item's power switch: other tools switch the plug with the item's API key,
// without the dashboard login. Only for a saved power switch (itemId null otherwise).
export default function SwitchHookPanel({ itemId, token, isServer }) {
  const [hook, setHook] = useState(undefined) // undefined = loading, null = none
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [confirm, setConfirm] = useState(null) // 'regenerate' | 'remove'

  useEffect(() => {
    if (!itemId) return
    let cancelled = false
    fetch(`api/items/${itemId}/switch-hook`, { headers: { Authorization: `Basic ${token}` } })
      .then(async res => {
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
        if (!cancelled) setHook(body.hook)
      })
      .catch(err => { if (!cancelled) { setError(err.message); setHook(null) } })
    return () => { cancelled = true }
  }, [itemId, token])

  async function change(method) {
    setConfirm(null)
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`api/items/${itemId}/switch-hook`, { method, headers: { Authorization: `Basic ${token}` } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
      setHook(body.hook)
      setShowKey(method === 'POST')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const curl = hook ? `curl -X POST -H "X-API-Key: ${hook.key}" ${hookUrl(itemId, '/on')}` : ''

  return (
    <div id="item-form-switch-hook" className="flex flex-col gap-2 border-t border-gray-200 dark:border-gray-700 pt-3">
      <span className="text-xs font-medium text-gray-700 dark:text-gray-300">Webhook</span>

      {!itemId && (
        <p className="text-xs text-gray-400 dark:text-gray-500">Save the switch first, then an API key can be created here.</p>
      )}
      {itemId && hook === undefined && <p className="text-xs text-gray-400 dark:text-gray-500">Loading…</p>}
      {error && <p id="item-form-switch-hook-error" className="text-xs text-red-600 dark:text-red-400">{error}</p>}

      {itemId && hook === null && (
        <div className="flex flex-col gap-2 items-start">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Lets other tools (Home Assistant, Shortcuts, cron, …) switch this plug on and off with an API key,
            without the dashboard login.
          </p>
          <button type="button" id="item-form-switch-hook-create-btn" className={SMALL_BUTTON} disabled={busy} onClick={() => change('POST')}>
            Create API key
          </button>
        </div>
      )}

      {itemId && hook && (
        <>
          <div id="item-form-switch-hook-urls" className="flex flex-col gap-1.5 rounded-lg bg-gray-50 dark:bg-gray-900/50 border border-gray-100 dark:border-gray-700/60 p-2">
            <UrlRow id="item-form-switch-hook-on-copy-btn" label="Switch on" method="POST" url={hookUrl(itemId, '/on')} />
            <UrlRow id="item-form-switch-hook-off-copy-btn" label="Switch off" method="POST" url={hookUrl(itemId, '/off')} />
            <UrlRow id="item-form-switch-hook-state-copy-btn" label="State" method="GET" url={hookUrl(itemId)} />
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[11px] text-gray-500 dark:text-gray-400 w-16 shrink-0">API key</span>
              <code id="item-form-switch-hook-key" className="flex-1 min-w-0 truncate text-[11px] font-mono text-gray-800 dark:text-gray-200">
                {showKey ? hook.key : '•'.repeat(24)}
              </code>
              <button type="button" id="item-form-switch-hook-show-btn" className={SMALL_BUTTON} onClick={() => setShowKey(v => !v)}>
                {showKey ? 'Hide' : 'Show'}
              </button>
              <CopyButton id="item-form-switch-hook-key-copy-btn" text={hook.key} />
            </div>
          </div>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Send the key in the header <code className="font-mono">X-API-Key</code> (or <code className="font-mono">Authorization: Bearer …</code>), never in the URL.
            {isServer && ' Switching off shuts the server down over SSH first; the call then answers 202 and finishes in the background.'}
          </p>
          <div className="flex items-center gap-2 min-w-0">
            <code className="flex-1 min-w-0 truncate text-[11px] font-mono text-gray-500 dark:text-gray-400" title={showKey ? curl : undefined}>
              {showKey ? curl : `curl -X POST -H "X-API-Key: …" ${hookUrl(itemId, '/on')}`}
            </code>
            <CopyButton id="item-form-switch-hook-curl-copy-btn" text={curl} label="Copy curl" />
          </div>

          {confirm ? (
            <div id="item-form-switch-hook-confirm" className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
              <span>{confirm === 'remove' ? 'Remove the webhook?' : 'Create a new key?'} The current key stops working at once.</span>
              <button type="button" id="item-form-switch-hook-confirm-ok-btn" className={SMALL_BUTTON} onClick={() => change(confirm === 'remove' ? 'DELETE' : 'POST')}>
                {confirm === 'remove' ? 'Remove' : 'New key'}
              </button>
              <button type="button" id="item-form-switch-hook-confirm-cancel-btn" className={SMALL_BUTTON} onClick={() => setConfirm(null)}>Cancel</button>
            </div>
          ) : (
            <div className="flex gap-2">
              <button type="button" id="item-form-switch-hook-regenerate-btn" className={SMALL_BUTTON} disabled={busy} onClick={() => setConfirm('regenerate')}>
                New key
              </button>
              <button type="button" id="item-form-switch-hook-remove-btn" className={`${SMALL_BUTTON} hover:text-red-600 dark:hover:text-red-400`} disabled={busy} onClick={() => setConfirm('remove')}>
                Remove webhook
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
