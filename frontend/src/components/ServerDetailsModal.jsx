import { useState, useEffect, useCallback } from 'react'
import WarningBadge, { WarningList } from './WarningBadge'

const DEFAULT_CHECK_INTERVAL_S = 60

function Row({ label, value, warn, title }) {
  return (
    <div title={title} className="flex items-center justify-between py-2 border-b border-gray-100 dark:border-gray-700 last:border-0">
      <span className="text-xs text-gray-500 dark:text-gray-400">{label}</span>
      <span className={`text-xs font-medium ${warn ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'}`}>
        {value ?? <span className="text-gray-400 dark:text-gray-600">—</span>}
      </span>
    </div>
  )
}

function formatGb(bytes) {
  const gb = bytes / 1024 ** 3
  return `${gb < 10 ? gb.toFixed(2) : gb.toFixed(1)} GB`
}

// Size with a fitting unit for the per-entry breakdown (entries are often far below 1 GB)
function formatSize(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`
}

// Hover / focus popup listing the subdirectories directly inside a monitored path (largest
// first) and the total of the files directly inside it
function PathBreakdown({ entry }) {
  const rows = entry.children ?? []
  return (
    <div
      role="tooltip"
      className="hidden group-hover:block group-focus-within:block absolute right-0 top-full mt-1 z-20 w-72 max-h-72 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-xl p-2 text-left"
    >
      <p className="text-[11px] text-gray-400 dark:text-gray-500 px-1 pb-1 mb-1 border-b border-gray-100 dark:border-gray-700 truncate" title={entry.path}>
        Inside {entry.path}
      </p>
      {rows.length === 0 && !entry.filesBytes ? (
        <p className="text-xs text-gray-400 dark:text-gray-500 px-1 py-0.5">Empty</p>
      ) : (
        <table className="w-full text-xs">
          <tbody>
            {rows.map(({ name, usedBytes }) => (
              <tr key={name}>
                <td className="px-1 py-0.5 font-mono text-gray-600 dark:text-gray-300 truncate max-w-[11rem]" title={name}>{name}/</td>
                <td className="px-1 py-0.5 text-right whitespace-nowrap text-gray-900 dark:text-white font-normal">{formatSize(usedBytes)}</td>
              </tr>
            ))}
            {entry.others && (
              <tr>
                <td className="px-1 py-0.5 text-gray-400 dark:text-gray-500 italic">{entry.others.count} more folders</td>
                <td className="px-1 py-0.5 text-right whitespace-nowrap text-gray-400 dark:text-gray-500 font-normal">{formatSize(entry.others.usedBytes)}</td>
              </tr>
            )}
            {entry.filesBytes > 0 && (
              <tr className="border-t border-gray-100 dark:border-gray-700">
                <td className="px-1 pt-1 pb-0.5 text-gray-500 dark:text-gray-400 italic">Files in this folder</td>
                <td className="px-1 pt-1 pb-0.5 text-right whitespace-nowrap text-gray-900 dark:text-white font-normal">{formatSize(entry.filesBytes)}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  )
}

// Storage used within each monitored path, with a bar towards its limit (if one is set)
function StorageMonitoringList({ monitored, usage, fetchedAt, warnings }) {
  if (monitored.length === 0) return null
  return (
    <div id="server-details-storage-monitoring" className="mt-3">
      <div className="flex items-baseline justify-between pb-1 border-b border-gray-200 dark:border-gray-700">
        <span className="text-xs font-semibold text-gray-700 dark:text-gray-300">Storage monitoring</span>
        {fetchedAt && (
          <span className="text-[11px] text-gray-400 dark:text-gray-500" title="Paths are measured at most every 5 minutes">
            measured {new Date(fetchedAt).toLocaleTimeString()}
          </span>
        )}
      </div>
      {monitored.map(({ path, maxGb }) => {
        const entry = usage.find(u => u.path === path)
        const warning = warnings.find(w => w.type === 'path' && w.path === path)
        const pct = entry && maxGb ? Math.min(100, entry.usedBytes / (maxGb * 1024 ** 3) * 100) : null
        return (
          <div key={path} className="py-2 border-b border-gray-100 dark:border-gray-700 last:border-0">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-mono text-gray-500 dark:text-gray-400 truncate" title={path}>{path}</span>
              <span
                // Focusable so the breakdown also opens on tap (touch devices have no hover)
                tabIndex={entry ? 0 : undefined}
                className={`group relative text-xs font-medium whitespace-nowrap inline-flex items-center gap-1 outline-none ${entry ? 'cursor-help' : ''} ${warning ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'}`}
              >
                {warning && <WarningBadge warnings={[warning]} size={12} />}
                {entry
                  ? <>
                      <span className="underline decoration-dotted decoration-gray-400 underline-offset-2">{formatGb(entry.usedBytes)}</span>
                      {maxGb != null && <span className="font-normal text-gray-400 dark:text-gray-500">&nbsp;/ {maxGb} GB</span>}
                      <PathBreakdown entry={entry} />
                    </>
                  : <span className="font-normal text-gray-400 dark:text-gray-500">{fetchedAt ? 'not found' : 'not measured yet'}</span>}
              </span>
            </div>
            {pct != null && (
              <div className="mt-1 h-1 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                <div
                  className={`h-full rounded-full ${warning ? 'bg-amber-500' : 'bg-blue-500'}`}
                  style={{ width: `${pct}%` }}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

export default function ServerDetailsModal({ item, token, onClose }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [lastFetched, setLastFetched] = useState(null)
  const mgmt = item.managementInfo
  const thresholds = mgmt?.storageWarnings ?? []
  const refreshMs = (mgmt?.checkInterval || DEFAULT_CHECK_INTERVAL_S) * 1000
  const warningOf = (type) => data?.warnings?.find(w => w.type === type)
  const withBadge = (warning, text) => text == null ? null : (
    <span className="inline-flex items-center gap-1">{warning && <WarningBadge warnings={[warning]} size={12} />}{text}</span>
  )

  const fetchDetails = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`api/items/${item.id}/details`, {
        headers: { Authorization: `Basic ${token}` },
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        throw new Error(body.error || `HTTP ${res.status}`)
      }
      const json = await res.json()
      setData(json)
      setLastFetched(new Date())
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [item.id, token])

  useEffect(() => {
    fetchDetails()
    const id = setInterval(fetchDetails, refreshMs)
    return () => clearInterval(id)
  }, [fetchDetails, refreshMs])

  return (
    <div id="server-details-modal" className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 dark:bg-black/60 p-4">
      <div id="server-details-dialog" className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl w-full max-w-sm flex flex-col">
        {/* Header */}
        <div id="server-details-header" className="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-700">
          <div>
            <h2 id="server-details-title" className="text-base font-semibold text-gray-900 dark:text-white">{item.name}</h2>
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">Server details</p>
          </div>
          <button
            id="server-details-close-btn"
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 text-lg leading-none"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div id="server-details-body" className="px-4 py-3 min-h-[160px] flex flex-col justify-center">
          {loading && !data && (
            <p className="text-sm text-gray-400 dark:text-gray-500 text-center">Fetching…</p>
          )}
          {error && (
            <p id="server-details-error" className="text-sm text-red-500 text-center">{error}</p>
          )}
          {data && (
            <div>
              {(data.offline || data.stale) && (
                <p
                  id="server-details-stale-notice"
                  role="status"
                  title={data.stale ? data.error : undefined}
                  className="mb-2 rounded-md bg-gray-100 dark:bg-gray-700/60 px-2.5 py-1.5 text-xs text-gray-600 dark:text-gray-300"
                >
                  {data.offline ? 'The server is offline at the moment' : 'The server could not be reached'}
                  {' – showing the last known values'}
                  {data.fetchedAt ? ` from ${new Date(data.fetchedAt).toLocaleString()}` : ''}.
                </p>
              )}
              <WarningList warnings={data.warnings} className="pb-2" />
              {data.distro && <Row label="OS" value={data.distro} />}
              {data.kernel && <Row label="Kernel" value={data.kernel} />}
              {data.storageList?.map(({ mount, value }) => {
                const [pct, used, total] = value.split('|')
                const threshold = thresholds.find(t => t.mount === mount)
                const warning = data.warnings?.find(w => w.type === 'storage' && w.mount === mount)
                return (
                  <Row
                    key={mount}
                    label={`Storage usage ${mount}${threshold ? ` (warn ≥ ${threshold.percent}%)` : ''}`}
                    value={<span className="inline-flex items-center gap-1">{warning && <WarningBadge warnings={[warning]} size={12} />}{`${pct} (${used})`}</span>}
                    warn={!!warning}
                    title={total ? `${used} / ${total} used` : undefined}
                  />
                )
              })}
              <Row
                label={`CPU usage${mgmt?.cpuWarning ? ` (warn ≥ ${mgmt.cpuWarning}%)` : ''}`}
                value={withBadge(warningOf('cpu'), data.cpuUsage)}
                warn={!!warningOf('cpu')}
              />
              <Row
                label={`Memory usage${mgmt?.memoryWarning ? ` (warn ≥ ${mgmt.memoryWarning}%)` : ''}`}
                value={data.memUsed && data.memTotal
                  ? withBadge(warningOf('memory'), `${Math.round(parseInt(data.memUsed) / parseInt(data.memTotal) * 100)}% (${data.memUsed})`)
                  : null}
                warn={!!warningOf('memory')}
              />
              <Row label="Started" value={data.startedAt} />
              <StorageMonitoringList
                monitored={mgmt?.storageMonitoring ?? []}
                usage={data.pathUsage ?? []}
                fetchedAt={data.pathUsageFetchedAt}
                warnings={data.warnings ?? []}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div id="server-details-footer" className="flex items-center justify-between px-4 py-3 border-t border-gray-200 dark:border-gray-700">
          <span className="text-xs text-gray-400 dark:text-gray-500">
            {loading && data ? 'Refreshing…' : lastFetched ? `Updated ${lastFetched.toLocaleTimeString()}` : ''}
          </span>
          <div className="flex items-center gap-2">
            <button
              id="server-details-refresh-btn"
              onClick={fetchDetails}
              disabled={loading}
              className="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-800 dark:hover:text-white disabled:opacity-40 transition-colors"
              title="Refresh now"
            >
              ↻
            </button>
            <button
              id="server-details-footer-close-btn"
              onClick={onClose}
              className="text-sm border border-gray-300 dark:border-gray-600 dark:text-gray-300 rounded px-4 py-1.5 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
