import { useState } from 'react'

const POWER_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <path d="M18.36 6.64A9 9 0 1 1 5.64 5.64" />
    <line x1="12" y1="2" x2="12" y2="12" />
  </svg>
)

const STATE_CLASS = {
  ON: 'border-green-500 text-green-600 dark:border-green-500 dark:text-green-400 hover:border-green-700 hover:text-green-800 dark:hover:text-green-300',
  OFF: 'border-gray-300 dark:border-gray-600 text-gray-400 dark:text-gray-500 hover:border-gray-500 hover:text-gray-900 dark:hover:text-white',
}

// Toggle for a Zigbee power switch (sw from item.zigbee.switches or item.powerSwitch).
// Switching off a plug that powers an online server: the backend shuts the server down over SSH first.
export default function PowerSwitchButton({ gatewayId, sw, onSwitch }) {
  const [confirming, setConfirming] = useState(false)
  const [loading, setLoading] = useState(false)
  const [toast, setToast] = useState(null) // { msg, isError }

  // the device name; the dialog adds the item it powers (sw.serverName)
  const label = sw.device
  const state = sw.state // 'ON' | 'OFF' | null (unknown)
  const targets = state === 'ON' ? ['off'] : state === 'OFF' ? ['on'] : ['on', 'off']
  const title = !sw.available
    ? `${label}: unavailable`
    : `${label}: ${state === 'ON' ? 'on' : state === 'OFF' ? 'off' : 'unknown'}${sw.power != null ? ` (${sw.power} W)` : ''}`
      + (sw.scheduleCount ? ` · ${sw.scheduleCount} scheduled` : '')
  const shutdownFirst = sw.serverId && sw.serverOnline

  function showToast(msg, isError = false) {
    setToast({ msg, isError })
    setTimeout(() => setToast(null), isError ? 6000 : 3500)
  }

  async function handleSwitch(target) {
    setConfirming(false)
    setLoading(true)
    try {
      const result = await onSwitch(gatewayId, sw.device, target)
      showToast(result?.output || `${label} switched ${target}`)
    } catch (err) {
      showToast(err.message || 'Unexpected error', true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="relative">
      <button
        onClick={() => setConfirming(true)}
        disabled={loading || !sw.available}
        title={title}
        aria-label={title}
        className={`border rounded p-1 disabled:opacity-40 transition-colors flex items-center justify-center ${STATE_CLASS[state] ?? STATE_CLASS.OFF}`}
      >
        {loading ? <span className="text-xs leading-none px-0.5">…</span> : POWER_ICON}
      </button>

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60 p-4">
          <div role="dialog" className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-sm flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-base font-semibold text-gray-900 dark:text-white">Power switch</h2>
              <button onClick={() => setConfirming(false)} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none">✕</button>
            </div>
            <div className="px-4 py-4 flex flex-col gap-3">
              <p className="text-sm text-gray-700 dark:text-gray-300">
                Switch {targets.length === 1 ? <strong>{targets[0]}</strong> : 'on or off'}{' '}
                <strong className="text-gray-900 dark:text-white">{label}</strong>
                {sw.serverName && <> (powers <strong className="text-gray-900 dark:text-white">{sw.serverName}</strong>)</>}?
              </p>
              {targets.includes('off') && shutdownFirst && (
                <p className="text-sm text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/50 border border-red-200 dark:border-red-900 rounded px-3 py-2">
                  {sw.serverName} is online. It will be shut down over SSH first; the power is switched off once it is unreachable.
                </p>
              )}
            </div>
            <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-gray-200 dark:border-gray-700">
              <button
                onClick={() => setConfirming(false)}
                className="text-sm border border-gray-300 dark:border-gray-600 dark:text-gray-300 rounded px-4 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
              >
                Cancel
              </button>
              {targets.map(t => (
                <button
                  key={t}
                  onClick={() => handleSwitch(t)}
                  className={`text-sm text-white rounded px-4 py-1.5 transition-colors ${t === 'off' ? 'bg-red-600 hover:bg-red-700' : 'bg-green-600 hover:bg-green-700'}`}
                >
                  {t === 'off' ? (shutdownFirst ? 'Shut down & switch off' : 'Switch off') : 'Switch on'}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`absolute bottom-full left-0 mb-2 z-20 text-xs px-2 py-1 rounded shadow whitespace-nowrap ${toast.isError ? 'bg-red-100 text-red-700' : 'bg-green-100 text-green-700'}`}>
          {toast.msg}
        </div>
      )}
    </div>
  )
}
